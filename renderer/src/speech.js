import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { initSync, Model } from 'phonon-tts/raw'

const require = createRequire(import.meta.url)
const VOICES = new Set(['reuben', 'easton', 'sterling', 'zoey', 'maeve'])
const DEFAULT_SEED = 4242424242424242n

function parseRendererVoice(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (VOICES.has(id)) return { provider: 'phonon', id, voice: id }
  if (id.startsWith('phonon:')) {
    const voice = id.slice('phonon:'.length)
    return VOICES.has(voice) ? { provider: 'phonon', id: voice, voice } : null
  }
  if (id.startsWith('kokoro:') || id.startsWith('elevenlabs:')) return { provider: 'remote', id, voice: id }
  return null
}

async function loadProviderModule() {
  if (!providerModulePromise) {
    providerModulePromise = (async () => {
      // The repository keeps renderer/ and server/ side by side. The CPU
      // image copies the renderer to /app/src and the provider to /app/server.
      const candidates = [
        new URL('../../server/src/speechProviders.js', import.meta.url),
        new URL('../server/src/speechProviders.js', import.meta.url),
      ]
      const url = candidates.find((candidate) => existsSync(candidate))
      if (!url) throw new Error('Remote speech provider is not available')
      providerModule = await import(url.href)
      return providerModule
    })().catch((error) => {
      providerModulePromise = null
      throw error
    })
  }
  return providerModulePromise
}

const assetCache = new Map()
const voiceIndexes = new Map()
let modelPromise = null
let generationQueue = Promise.resolve()
let providerModulePromise = null
let providerModule = null

export function abortError() {
  const error = new Error('Generation cancelled')
  error.name = 'AbortError'
  return error
}

function localAssetDirectory() {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    process.env.PHONON_ASSET_DIR,
    // Repository checkout, regardless of whether npm runs from root or renderer/.
    path.resolve(moduleDirectory, '../../public/phonon'),
    // Dockerfile.cpu copies the shared assets to /app/assets/phonon.
    path.resolve(moduleDirectory, '../assets/phonon'),
    path.resolve('public/phonon'),
    path.resolve('renderer/assets/phonon'),
    path.resolve('assets/phonon'),
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) || null
}

function remoteAssetBase() {
  if (process.env.PHONON_ASSET_BASE_URL) return process.env.PHONON_ASSET_BASE_URL.replace(/\/+$/, '')
  const productionUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
  if (productionUrl) {
    const base = /^https?:\/\//i.test(productionUrl) ? productionUrl : `https://${productionUrl}`
    return `${base.replace(/\/+$/, '')}/phonon`
  }
  return null
}

async function fetchAsset(name) {
  const localDirectory = localAssetDirectory()
  if (localDirectory) {
    const localPath = path.join(localDirectory, name)
    if (existsSync(localPath)) return fs.readFile(localPath)
  }
  const base = remoteAssetBase()
  if (!base) {
    throw new Error(`Phonon asset ${name} is not available. Set PHONON_ASSET_DIR or PHONON_ASSET_BASE_URL.`)
  }
  let url
  try { url = new URL(`${base}/${name}`) } catch { throw new Error('Invalid PHONON_ASSET_BASE_URL') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('PHONON_ASSET_BASE_URL must be a public HTTP(S) URL')
  }
  const response = await fetch(url, {
    headers: { accept: 'application/octet-stream' },
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`Phonon asset ${name} returned ${response.status}`)
  if (!response.body) throw new Error(`Phonon asset ${name} had no body`)
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  const limit = name === 'model.q8.gguf' ? 100 * 1024 * 1024 : 4 * 1024 * 1024
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => {})
        throw new Error(`Phonon asset ${name} is too large`)
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

function asset(name) {
  if (!assetCache.has(name)) {
    const pending = fetchAsset(name).catch((error) => {
      assetCache.delete(name)
      throw error
    })
    assetCache.set(name, pending)
  }
  return assetCache.get(name)
}

async function getModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      const [weights, tokenizer, config, wasm] = await Promise.all([
        asset('model.q8.gguf'), asset('tokenizer.json'), asset('config.json'),
        fs.readFile(require.resolve('phonon-tts/wasm/phonon_tts_bg.wasm')),
      ])
      initSync({ module: wasm })
      const loaded = await Model.load(weights, tokenizer, config, 'q8', 'en', null, null, 'cpu')
      return loaded
    })().catch((error) => {
      modelPromise = null
      throw error
    })
  }
  return modelPromise
}

async function voiceIndex(model, voice) {
  if (!VOICES.has(voice)) throw new Error(`Unknown narration voice: ${voice}`)
  if (!voiceIndexes.has(voice)) {
    const pending = (async () => {
      const bytes = await asset(`voice-${voice}.safetensors`)
      const index = model.add_voice(bytes)
      await model.flush()
      return index
    })().catch((error) => {
      voiceIndexes.delete(voice)
      throw error
    })
    voiceIndexes.set(voice, pending)
  }
  return voiceIndexes.get(voice)
}

async function generate(model, text, voice, signal, onProgress) {
  const index = await voiceIndex(model, voice)
  if (signal?.aborted) throw abortError()
  const chunks = model.start_generation(index, text, 0.3, DEFAULT_SEED)
  const pcm = []
  let samples = 0
  try {
    for (;;) {
      if (signal?.aborted) throw abortError()
      const tokens = model.next_chunk()
      if (tokens === undefined) break
      await onProgress?.({ stage: 'synthesizing_narration', tokens })
      for (;;) {
        if (signal?.aborted) throw abortError()
        const frame = await model.generation_step()
        if (frame === undefined) break
        const samplesInFrame = frame instanceof Float32Array ? frame : new Float32Array(frame)
        pcm.push(samplesInFrame)
        samples += samplesInFrame.length
      }
    }
  } finally {
    try { model.stop_generation() } catch { /* preserve the original generation error */ }
  }
  if (!samples) throw new Error('The server speech engine returned no audio')
  const output = new Float32Array(samples)
  let offset = 0
  for (const chunk of pcm) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return { pcm: output, sampleRate: model.sample_rate() }
}

/**
 * Synthesize on the server using the same CPU Phonon checkpoint as the browser
 * fallback. Calls are serialized because one WASM model cannot generate twice
 * concurrently.
 */
export function synthesizeSpeech(text, {
  voice = 'reuben', signal, onProgress, fetchImpl, env, tts,
} = {}) {
  const parsed = parseRendererVoice(voice)
  const run = generationQueue.then(async () => {
    if (signal?.aborted) throw abortError()
    if (!parsed) throw new Error(`Unknown narration voice: ${voice}`)
    if (parsed.provider === 'remote') {
      const providers = await loadProviderModule()
      return providers.synthesizeProviderSpeech(text, { voice: parsed.id, signal, fetchImpl, env, tts })
    }
    const model = await getModel()
    return generate(model, text, parsed.voice, signal, onProgress)
  })
  generationQueue = run.catch(() => {})
  return run
}

export function resetSpeechForTests() {
  modelPromise = null
  generationQueue = Promise.resolve()
  providerModulePromise = null
  providerModule?.resetProviderSpeechForTests()
  providerModule = null
  assetCache.clear()
  voiceIndexes.clear()
}
