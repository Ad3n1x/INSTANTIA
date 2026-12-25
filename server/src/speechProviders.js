import { getElevenLabsApiKey, parseVoiceId } from './voiceCatalog.js'

export const SPEECH_SAMPLE_RATE = 24_000
export const SPEECH_TEXT_LIMIT = 12_000
const MAX_ELEVENLABS_BYTES = 20 * 1024 * 1024
const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'
let kokoroPromise = null
let kokoroQueue = Promise.resolve()

function cleanText(text) {
  if (typeof text !== 'string') throw new Error('Narration text must be text')
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) throw new Error('Narration text is required')
  if (cleaned.length > SPEECH_TEXT_LIMIT) throw new Error(`Narration text is limited to ${SPEECH_TEXT_LIMIT} characters`)
  return cleaned
}

function assertActive(signal) {
  if (signal?.aborted) {
    const error = new Error('Generation cancelled')
    error.name = 'AbortError'
    throw error
  }
}

function resample(pcm, inputRate, outputRate = SPEECH_SAMPLE_RATE) {
  if (inputRate === outputRate) return pcm
  if (!Number.isFinite(inputRate) || inputRate <= 0) throw new Error('Speech returned an invalid sample rate')
  const length = Math.max(1, Math.round((pcm.length / inputRate) * outputRate))
  const output = new Float32Array(length)
  const ratio = inputRate / outputRate
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio
    const left = Math.min(pcm.length - 1, Math.floor(position))
    const right = Math.min(pcm.length - 1, left + 1)
    const fraction = position - left
    output[index] = pcm[left] * (1 - fraction) + pcm[right] * fraction
  }
  return output
}

function pcm16ToFloat32(bytes) {
  const output = new Float32Array(Math.floor(bytes.byteLength / 2))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < output.length; index += 1) {
    output[index] = view.getInt16(index * 2, true) / 32768
  }
  return output
}

/** Accept raw S16LE PCM, and tolerate a WAV response from an API proxy. */
function decodeElevenLabsPcm(bytes) {
  if (bytes.byteLength < 2) throw new Error('ElevenLabs returned empty audio')
  if (bytes.byteLength % 2 !== 0) throw new Error('ElevenLabs returned incomplete PCM audio')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const isWav = bytes.byteLength >= 12
    && view.getUint32(0, false) === 0x52494646
    && view.getUint32(8, false) === 0x57415645
  if (!isWav) return { pcm: pcm16ToFloat32(bytes), sampleRate: SPEECH_SAMPLE_RATE }
  let offset = 12
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let data = null
  while (offset + 8 <= bytes.byteLength) {
    const id = view.getUint32(offset, false)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + size > bytes.byteLength) break
    if (id === 0x666d7420 && size >= 16) {
      channels = view.getUint16(start + 2, true)
      sampleRate = view.getUint32(start + 4, true)
      bitsPerSample = view.getUint16(start + 14, true)
    } else if (id === 0x64617461) {
      data = new Uint8Array(bytes.buffer, bytes.byteOffset + start, size)
    }
    offset = start + size + (size % 2)
  }
  if (!data || channels !== 1 || bitsPerSample !== 16 || !sampleRate) {
    throw new Error('ElevenLabs returned an unsupported audio format')
  }
  return { pcm: pcm16ToFloat32(data), sampleRate }
}

async function synthesizeElevenLabs(text, voice, {
  signal, fetchImpl = globalThis.fetch, env = process.env,
} = {}) {
  const apiKey = getElevenLabsApiKey(env)
  if (!apiKey) throw new Error('ElevenLabs API key is not configured')
  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}`)
  url.searchParams.set('output_format', 'pcm_24000')
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      accept: 'audio/*',
      'content-type': 'application/json',
      'xi-api-key': apiKey,
    },
    body: JSON.stringify({
      text,
      model_id: env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2',
    }),
    signal: signal || AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`ElevenLabs speech failed (${response.status})`)
  const contentType = response.headers.get('content-type') || ''
  if (/mpeg|mp3|ogg|opus/i.test(contentType)) {
    throw new Error('ElevenLabs did not return the requested PCM format')
  }
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_ELEVENLABS_BYTES) {
    throw new Error('ElevenLabs speech response is too large')
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > MAX_ELEVENLABS_BYTES) throw new Error('ElevenLabs speech response is too large')
  assertActive(signal)
  const decoded = decodeElevenLabsPcm(bytes)
  return { pcm: resample(decoded.pcm, decoded.sampleRate), sampleRate: SPEECH_SAMPLE_RATE }
}

async function getKokoro(env) {
  if (!kokoroPromise) {
    kokoroPromise = (async () => {
      const { KokoroTTS } = await import('kokoro-js')
      return KokoroTTS.from_pretrained(env.KOKORO_MODEL_ID || KOKORO_MODEL_ID, {
        dtype: env.KOKORO_DTYPE || 'q8',
        device: 'cpu',
      })
    })().catch((error) => {
      kokoroPromise = null
      throw error
    })
  }
  return kokoroPromise
}

async function generateKokoro(text, voice, { signal, env, tts }) {
  assertActive(signal)
  const instance = tts || await getKokoro(env)
  assertActive(signal)
  const audio = await instance.generate(text, { voice })
  assertActive(signal)
  const samples = audio?.audio
  if (!samples || !samples.length) throw new Error('Kokoro returned no audio')
  const pcm = samples instanceof Float32Array ? samples : Float32Array.from(samples)
  const sampleRate = Number(audio.sampling_rate) || SPEECH_SAMPLE_RATE
  return { pcm: resample(pcm, sampleRate), sampleRate: SPEECH_SAMPLE_RATE }
}

export async function synthesizeKokoroSpeech(text, {
  voice = 'af_heart', signal, env = process.env, tts = null,
} = {}) {
  // A supplied instance is useful for deterministic tests and does not share
  // the production model queue.
  if (tts) return generateKokoro(text, voice, { signal, env, tts })
  const run = kokoroQueue.then(() => generateKokoro(text, voice, { signal, env, tts }))
  kokoroQueue = run.catch(() => {})
  return run
}

/** Encode mono float PCM as a 16-bit WAV for the browser speech endpoint. */
export function encodeWav(pcm, sampleRate = SPEECH_SAMPLE_RATE) {
  const dataSize = pcm.length * 2
  const output = Buffer.alloc(44 + dataSize)
  output.write('RIFF', 0, 'ascii')
  output.writeUInt32LE(36 + dataSize, 4)
  output.write('WAVE', 8, 'ascii')
  output.write('fmt ', 12, 'ascii')
  output.writeUInt32LE(16, 16)
  output.writeUInt16LE(1, 20)
  output.writeUInt16LE(1, 22)
  output.writeUInt32LE(sampleRate, 24)
  output.writeUInt32LE(sampleRate * 2, 28)
  output.writeUInt16LE(2, 32)
  output.writeUInt16LE(16, 34)
  output.write('data', 36, 'ascii')
  output.writeUInt32LE(dataSize, 40)
  for (let index = 0; index < pcm.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, pcm[index])) * 0x7fff
    output.writeInt16LE(Math.round(sample), 44 + index * 2)
  }
  return output
}

/** Synthesize a remote provider. Phonon stays in the renderer/browser path. */
export async function synthesizeProviderSpeech(text, options = {}) {
  const cleaned = cleanText(text)
  const parsed = parseVoiceId(options.voice || 'reuben')
  if (!parsed) throw new Error('Unknown narration voice')
  if (parsed.provider === 'phonon') throw new Error('Phonon narration is not available through the remote speech endpoint')
  if (parsed.provider === 'elevenlabs') {
    return synthesizeElevenLabs(cleaned, parsed.voice, options)
  }
  if (parsed.provider === 'kokoro') {
    return synthesizeKokoroSpeech(cleaned, { ...options, voice: parsed.voice })
  }
  throw new Error('Unsupported narration provider')
}

export function resetProviderSpeechForTests() {
  kokoroPromise = null
  kokoroQueue = Promise.resolve()
}
