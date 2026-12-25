import {
  AudioBufferSource as MediabunnyAudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
} from 'mediabunny'
import { abortError, type PreparedAudio } from './narration'

const FPS = 30
const VIDEO_BITRATE = 2_000_000
const AUDIO_BITRATE = 128_000

export interface Mp4RenderOptions {
  canvas: HTMLCanvasElement
  drawFrame: (timestamp: number) => void
  durationSec: number
  audio: PreparedAudio | null
  audioContext: AudioContext | null
  signal?: AbortSignal
  onProgress: (progress: number) => void
}

function mixedAudioBuffer(
  context: AudioContext,
  audio: PreparedAudio,
  durationSec: number,
): AudioBuffer {
  const sampleRate = audio.sampleRate
  const length = Math.max(1, Math.round(durationSec * sampleRate))
  const mixed = new Float32Array(length)
  const musicGain = audio.narration ? 0.22 : 0.42

  for (let index = 0; index < length; index += 1) {
    let sample = 0
    if (audio.music && index < audio.music.length) sample += audio.music[index] * musicGain
    if (audio.narration && index < audio.narration.length) sample += audio.narration[index]
    // Match the recorder's master gain and prevent clipping when both tracks play.
    mixed[index] = Math.max(-1, Math.min(1, sample * 0.9))
  }

  const buffer = context.createBuffer(1, length, sampleRate)
  buffer.getChannelData(0).set(mixed)
  return buffer
}

async function selectAudioCodec(): Promise<'aac' | 'opus' | null> {
  if (typeof AudioEncoder === 'undefined') return null
  const candidates = [
    {
      codec: 'aac' as const,
      config: { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: AUDIO_BITRATE },
    },
    {
      codec: 'opus' as const,
      config: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: AUDIO_BITRATE },
    },
  ]
  for (const candidate of candidates) {
    try {
      const support = await AudioEncoder.isConfigSupported(candidate.config)
      if (support.supported) return candidate.codec
    } catch {
      // Try the next WebCodecs audio codec.
    }
  }
  return null
}

async function supportsAvc(width: number, height: number): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false
  for (const codec of ['avc1.4d001f', 'avc1.42001f', 'avc1.640028']) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec, width, height, bitrate: VIDEO_BITRATE, framerate: FPS,
      })
      if (support.supported) return true
    } catch {
      // Try another H.264 profile/level.
    }
  }
  return false
}

/**
 * Render deterministic, fixed-timestamp frames through WebCodecs and mux a real
 * MP4. Unlike MediaRecorder, this does not depend on real-time canvas capture.
 */
export async function renderMp4({
  canvas,
  drawFrame,
  durationSec,
  audio,
  audioContext,
  signal,
  onProgress,
}: Mp4RenderOptions): Promise<Blob> {
  if (!await supportsAvc(canvas.width, canvas.height)) {
    throw new Error('This browser cannot encode H.264 video')
  }

  let audioCodec: 'aac' | 'opus' | null = null
  let audioBuffer: AudioBuffer | null = null
  if (audio) {
    if (!audioContext) throw new Error('An audio context is required for narration')
    audioCodec = await selectAudioCodec()
    if (!audioCodec) throw new Error('This browser cannot encode audio for MP4')
    audioBuffer = mixedAudioBuffer(audioContext, audio, durationSec)
  }

  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat(), target })
  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    bitrate: VIDEO_BITRATE,
    latencyMode: 'quality',
  })
  output.addVideoTrack(videoSource, { frameRate: FPS })

  let audioSource: MediabunnyAudioBufferSource | null = null
  if (audioCodec && audioBuffer) {
    audioSource = new MediabunnyAudioBufferSource({
      codec: audioCodec,
      bitrate: AUDIO_BITRATE,
      transform: { sampleRate: 48000, numberOfChannels: 1 },
    })
    output.addAudioTrack(audioSource)
  }

  try {
    await output.start()
    if (audioSource && audioBuffer) await audioSource.add(audioBuffer)

    const totalFrames = Math.max(1, Math.round(durationSec * FPS))
    for (let frame = 0; frame < totalFrames; frame += 1) {
      if (signal?.aborted) throw abortError()
      const timestamp = frame / FPS
      drawFrame(timestamp)
      await videoSource.add(timestamp, 1 / FPS)
      onProgress(((frame + 1) / totalFrames) * 100)
    }

    videoSource.close()
    audioSource?.close()
    await output.finalize()
    if (!target.buffer) throw new Error('The MP4 encoder returned no data')
    return new Blob([target.buffer], { type: 'video/mp4' })
  } catch (error) {
    await output.cancel().catch(() => {})
    throw error
  }
}
