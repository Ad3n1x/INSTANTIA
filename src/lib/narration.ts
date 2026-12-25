import type { LinkMeta } from './urlTools'
import { decodeWav, resample, synthesizeCompatibilitySpeech } from './espeak'
import { fetchRemoteSpeech } from './voiceApi'
import {
  isPhononVoiceId,
  isRemoteVoiceId,
  PHONON_VOICES,
  type NarrationVoiceId as VoiceId,
  type PhononVoiceId,
} from './voices'

export type AudioStage = 'loading_voice' | 'synthesizing_narration' | 'creating_music'
export type AudioProgress = (stage: AudioStage, progress: number) => void

export interface PreparedAudio {
  narration: Float32Array | null
  music: Float32Array | null
  sampleRate: number
  warning: string | null
}

// Keep the original export for callers that only need the on-device voices.
export const NARRATION_VOICES = PHONON_VOICES
export type NarrationVoiceId = VoiceId

interface PrepareAudioOptions {
  script: string
  durationSec: number
  narration: boolean
  music: boolean
  voice?: NarrationVoiceId
  signal?: AbortSignal
  onProgress?: AudioProgress
}

const SAMPLE_RATE = 24000

function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function truncateWords(value: string, maxWords: number): string {
  const words = cleanText(value).split(' ').filter(Boolean)
  if (words.length <= maxWords) return words.join(' ')
  const clipped = words.slice(0, Math.max(1, maxWords)).join(' ')
  return /[.!?]$/.test(clipped) ? clipped : `${clipped}.`
}

function wordCount(value: string): number {
  const text = cleanText(value)
  return text ? text.split(' ').length : 0
}

function asSentence(value: string): string {
  const text = cleanText(value).replace(/[.!?]+$/, '')
  return text ? `${text}.` : ''
}

function fitSentence(value: string, maxWords: number): string {
  const text = cleanText(value)
  return wordCount(text) <= maxWords ? asSentence(text) : asSentence(truncateWords(text, maxWords))
}

/** A short, coherent script for the default duration-selected narration. */
export function defaultNarrationScript(meta: LinkMeta, durationSec: number): string {
  const maxWords = Math.max(12, Math.floor(durationSec * 3.1))
  const hostname = cleanText(meta.hostname) || 'this link'
  const rawTitle = cleanText(meta.title)
  const title = !rawTitle || rawTitle.replace(/^www\./, '') === hostname.replace(/^www\./, '')
    ? `Welcome to ${hostname}.`
    : fitSentence(rawTitle, Math.max(3, Math.floor(maxWords * 0.28)))

  const analysisPoints = (Array.isArray(meta.analysis?.keyPoints) ? meta.analysis.keyPoints : [])
    .filter((point) => typeof point === 'string')
    .map((point) => cleanText(point))
    .filter(Boolean)
    .slice(0, 4)
  if (analysisPoints.length) {
    const analysisCta = `Visit ${hostname} to learn more.`
    const selected: string[] = []
    for (const point of analysisPoints) {
      const used = wordCount([title, ...selected, analysisCta].join(' '))
      const remaining = maxWords - used - 1
      if (remaining < 3) break
      const fitted = fitSentence(point, remaining)
      const candidate = [title, ...selected, fitted, analysisCta].join(' ')
      if (wordCount(candidate) <= maxWords) {
        selected.push(fitted)
        if (wordCount(candidate) >= maxWords * 0.85) break
      }
    }
    const full = [title, ...selected, analysisCta].join(' ')
    if (selected.length && wordCount(full) <= maxWords) return full
  }

  const description = cleanText(meta.description || meta.analysis?.description || '')
  const descriptionSentence = description
    ? fitSentence(description, Math.max(4, Math.floor(maxWords * 0.42)))
    : 'Explore this link and discover what it offers.'
  const cta = `Visit ${hostname} to learn more.`
  const full = `${title} ${descriptionSentence} ${cta}`
  if (wordCount(full) <= maxWords) {
    if (wordCount(full) < maxWords * 0.45) {
      const detail = `Here is a quick look at ${hostname} and the highlights worth exploring.`
      const expanded = `${title} ${descriptionSentence} ${detail} ${cta}`
      if (wordCount(expanded) <= maxWords) return expanded
    }
    return full
  }

  // Keep whole sentences instead of cutting a hostname or a caption mid-word.
  const titleAndCta = `${title} ${cta}`
  if (wordCount(titleAndCta) <= maxWords) return titleAndCta
  const descriptionAndCta = `${descriptionSentence} ${cta}`
  if (wordCount(descriptionAndCta) <= maxWords) return descriptionAndCta
  return cta
}

/** Split on sentence punctuation, but not on dots inside domains or decimals. */
export function splitScriptSentences(script: string): string[] {
  const text = cleanText(script)
  const parts: string[] = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    if (!'.!?'.includes(text[index])) continue
    const next = text[index + 1]
    if (next && !/\s/.test(next)) continue
    const part = text.slice(start, index + 1).trim()
    if (part) parts.push(part)
    start = index + 1
  }
  const tail = text.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function srtTime(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(totalMs / 3_600_000)
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000)
  const secs = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

export interface CaptionCue {
  text: string
  start: number
  end: number
}

/** Captions follow the spoken script and are distributed across the selected duration. */
export function createCaptionCues(script: string, durationSec: number): CaptionCue[] {
  const sentences = splitScriptSentences(script)
  if (sentences.length === 0) return []
  // Short cues remain readable on screen instead of putting a whole paragraph
  // in one caption. Sentence punctuation and domain dots are preserved.
  const captions = sentences.flatMap((sentence) => {
    const words = sentence.split(' ')
    const chunks: string[] = []
    for (let index = 0; index < words.length; index += 9) {
      chunks.push(words.slice(index, index + 9).join(' '))
    }
    return chunks
  })
  const words = captions.map((caption) => Math.max(1, wordCount(caption)))
  const totalWords = words.reduce((sum, count) => sum + count, 0)
  const duration = Math.max(0.1, durationSec)
  let elapsed = 0
  return captions.map((text, index) => {
    const start = elapsed
    const end = index === captions.length - 1
      ? duration
      : start + (duration * words[index]) / totalWords
    elapsed = end
    return { text, start, end }
  })
}

export function captionAt(cues: CaptionCue[], timestamp: number): string {
  const current = cues.find((cue) => timestamp >= cue.start && timestamp < cue.end)
  if (current) return current.text
  const last = cues[cues.length - 1]
  return last && timestamp >= last.end ? last.text : ''
}

export function createSrt(script: string, durationSec: number): string {
  return createCaptionCues(script, durationSec).map((cue, index) =>
    `${index + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}\n`,
  ).join('\n')
}



export function abortError(): Error {
  const error = new Error('Generation cancelled')
  error.name = 'AbortError'
  return error
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type PhononInstance = import('phonon-tts').PhononTTS
let phononPromise: Promise<PhononInstance> | null = null

// Apache-2.0 Phonon 31M English assets verified by the publishing workflow and
// served from the app itself, avoiding cross-origin model downloads.
const PHONON_ASSET_BASE = '/phonon'
const phononAsset = (file: string) => `${PHONON_ASSET_BASE}/${file}`

function phononModel(): import('phonon-tts').ModelSpec {
  return {
    weights: { q8: phononAsset('model.q8.gguf') },
    tokenizer: phononAsset('tokenizer.json'),
    config: phononAsset('config.json'),
    voices: Object.fromEntries(PHONON_VOICES.map((voice) => [
      voice.id,
      phononAsset(`voice-${voice.id}.safetensors`),
    ])),
    defaultVoice: 'reuben',
  }
}

async function getPhonon(voice: PhononVoiceId, onProgress?: AudioProgress): Promise<PhononInstance> {
  if (!phononPromise) {
    phononPromise = import('phonon-tts')
      .then(({ PhononTTS }) => PhononTTS.load({
        lang: 'en',
        quant: 'q8',
        device: 'cpu',
        threads: 1,
        model: phononModel(),
        voices: [voice],
        onProgress: ({ loaded, total }) => {
          if (total && total > 0) {
            onProgress?.('loading_voice', Math.min(95, (loaded / total) * 100))
          }
        },
      }))
      .catch((error) => {
        phononPromise = null
        throw error
      })
  }
  return phononPromise
}

/** Fit narration to the video without slowing short clips; long clips are gently accelerated. */
function fitNarration(pcm: Float32Array, durationSec: number): { pcm: Float32Array; speed: number } {
  if (pcm.length === 0) throw new Error('The speech engine returned no audio')
  const targetLength = Math.max(1, Math.round(durationSec * SAMPLE_RATE))
  if (pcm.length <= targetLength) {
    const padded = new Float32Array(targetLength)
    padded.set(pcm)
    return { pcm: padded, speed: 1 }
  }
  const speed = pcm.length / targetLength
  const fitted = new Float32Array(targetLength)
  for (let index = 0; index < targetLength; index += 1) {
    const position = index * speed
    const left = Math.floor(position)
    const right = Math.min(pcm.length - 1, left + 1)
    const fraction = position - left
    fitted[index] = pcm[left] * (1 - fraction) + pcm[right] * fraction
  }
  return { pcm: fitted, speed }
}

async function synthesizeRemote(
  text: string,
  voice: NarrationVoiceId,
  signal?: AbortSignal,
  onProgress?: AudioProgress,
): Promise<{ pcm: Float32Array; sampleRate: number }> {
  onProgress?.('loading_voice', 0)
  const buffer = await fetchRemoteSpeech(text, voice, signal)
  if (signal?.aborted) throw abortError()
  onProgress?.('synthesizing_narration', 20)
  const decoded = decodeWav(new Uint8Array(buffer))
  return {
    pcm: resample(decoded.pcm, decoded.sampleRate, SAMPLE_RATE),
    sampleRate: SAMPLE_RATE,
  }
}

/** A quiet, original ambient bed made with oscillators—no external music file is needed. */
function createMusic(durationSec: number): Float32Array {
  const length = Math.max(1, Math.round(durationSec * SAMPLE_RATE))
  const data = new Float32Array(length)
  const chords = [
    [220.0, 277.18, 329.63],
    [196.0, 246.94, 293.66],
    [174.61, 220.0, 261.63],
    [196.0, 246.94, 329.63],
  ]
  const chordDuration = 4
  for (let index = 0; index < length; index += 1) {
    const time = index / SAMPLE_RATE
    const chordIndex = Math.floor(time / chordDuration) % chords.length
    const local = time % chordDuration
    const chord = chords[chordIndex]
    const chordFade = Math.min(1, local / 0.45, (chordDuration - local) / 0.45)
    const globalFade = Math.min(1, time / 1.2, (durationSec - time) / 1.2)
    const pad = chord.reduce((sum, frequency) => sum + Math.sin(2 * Math.PI * frequency * time), 0) / chord.length
    const arpFrequency = chord[Math.floor(time * 2) % chord.length] * 2
    const arp = Math.sin(2 * Math.PI * arpFrequency * time) * (0.35 + 0.65 * Math.sin(2 * Math.PI * 2 * time) ** 2)
    data[index] = (pad * 0.055 + arp * 0.018) * Math.max(0, chordFade) * Math.max(0, globalFade)
  }
  return data
}

/**
 * Prepare audio before recording. Narration and music are returned as PCM so the
 * recorder can capture them through a MediaStreamAudioDestinationNode.
 */
export async function prepareAudio({
  script,
  durationSec,
  narration,
  music,
  voice = 'reuben',
  signal,
  onProgress,
}: PrepareAudioOptions): Promise<PreparedAudio> {
  let narrationPcm: Float32Array | null = null
  let warning: string | null = null

  if (narration && cleanText(script)) {
    try {
      onProgress?.('loading_voice', 0)
      let speech: { pcm: Float32Array; sampleRate: number }
      if (isRemoteVoiceId(voice)) {
        speech = await synthesizeRemote(cleanText(script), voice, signal, onProgress)
      } else {
        if (!isPhononVoiceId(voice)) throw new Error(`Unknown narration voice: ${voice}`)
        const tts = await getPhonon(voice, onProgress)
        if (signal?.aborted) throw abortError()
        onProgress?.('synthesizing_narration', 5)
        const pcm = await tts.synth(cleanText(script), { signal, voice })
        speech = { pcm, sampleRate: SAMPLE_RATE }
      }
      if (isAbort(null, signal)) throw abortError()
      const fitted = fitNarration(speech.pcm, durationSec)
      narrationPcm = fitted.pcm
      if (fitted.speed > 1.8) {
        warning = 'Narration was sped up to fit the selected duration.'
      }
      onProgress?.('synthesizing_narration', 90)
    } catch (error) {
      if (isAbort(error, signal)) throw abortError()
      try {
        onProgress?.('loading_voice', 0)
        const compatibility = await synthesizeCompatibilitySpeech(cleanText(script))
        if (signal?.aborted) throw abortError()
        const fitted = fitNarration(compatibility.pcm, durationSec)
        narrationPcm = fitted.pcm
        warning = 'The neural voice was unavailable, so narration uses the built-in compatibility voice.'
      } catch (fallbackError) {
        if (isAbort(fallbackError, signal)) throw abortError()
        if (!music) {
          throw new Error(`Narration could not be generated: ${errorMessage(error)}; ${errorMessage(fallbackError)}`)
        }
        warning = `Narration unavailable: ${errorMessage(error)} Music will still be included.`
      }
    }
  }

  let musicPcm: Float32Array | null = null
  if (music) {
    onProgress?.('creating_music', 50)
    musicPcm = createMusic(durationSec)
  }

  return { narration: narrationPcm, music: musicPcm, sampleRate: SAMPLE_RATE, warning }
}
