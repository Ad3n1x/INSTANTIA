import type { LinkMeta } from './urlTools'
import { drawCaption } from './captions'
import { createWebGLCompositor, type WebGLCompositor } from './webglCompositor'
// Keep the encoder in the entry bundle. A lazy hashed chunk can 404 after a
// deployment when an already-loaded HTML entry references an older asset.
import { renderMp4 } from './mp4Engine'
import {
  abortError,
  createCaptionCues,
  createSrt,
  defaultNarrationScript,
  prepareAudio,
  type AudioProgress,
  type PreparedAudio,
  type NarrationVoiceId,
} from './narration'

export type TemplateId = 'cinematic' | 'minimal' | 'bold' | 'news'
export type AspectId = '16:9' | '9:16' | '1:1' | '4:5'

export interface Template {
  id: TemplateId
  name: string
  tagline: string
  bg: string
  bg2: string
  accent: string
  accent2: string
  text: string
  muted: string
  font: string
}

export const TEMPLATES: Template[] = [
  {
    id: 'cinematic', name: 'Cinematic', tagline: 'Moody gradients, film feel',
    bg: '#0b0614', bg2: '#1a0b2e', accent: '#a78bfa', accent2: '#f472b6',
    text: '#ffffff', muted: 'rgba(255,255,255,0.65)', font: "'Space Grotesk', sans-serif",
  },
  {
    id: 'minimal', name: 'Minimal', tagline: 'Clean light, lots of air',
    bg: '#fafafa', bg2: '#eef2ff', accent: '#4f46e5', accent2: '#06b6d4',
    text: '#0f172a', muted: 'rgba(15,23,42,0.6)', font: "'Inter', sans-serif",
  },
  {
    id: 'bold', name: 'Bold', tagline: 'High energy, loud colors',
    bg: '#0a0a0a', bg2: '#111111', accent: '#facc15', accent2: '#ef4444',
    text: '#ffffff', muted: 'rgba(255,255,255,0.7)', font: "'Space Grotesk', sans-serif",
  },
  {
    id: 'news', name: 'News', tagline: 'Broadcast lower-third style',
    bg: '#0f172a', bg2: '#1e293b', accent: '#38bdf8', accent2: '#818cf8',
    text: '#ffffff', muted: 'rgba(255,255,255,0.65)', font: "'Inter', sans-serif",
  },
]

export const ASPECTS: Record<AspectId, { w: number; h: number; label: string; hint: string }> = {
  '16:9': { w: 1280, h: 720, label: '16:9', hint: 'YouTube / landscape' },
  '9:16': { w: 720, h: 1280, label: '9:16', hint: 'TikTok / Reels / Shorts' },
  '1:1': { w: 960, h: 960, label: '1:1', hint: 'Feed / square' },
  '4:5': { w: 1080, h: 1350, label: '4:5', hint: 'Instagram / portrait feed' },
}

export interface Scene {
  id?: string
  type: 'hook' | 'image' | 'text' | 'screenshot' | 'outro'
  title?: string
  body?: string
  image?: string | null
  kicker?: string
  narration?: string
  duration?: number
}

export function buildScenes(meta: LinkMeta): Scene[] {
  const scenes: Scene[] = []
  const points = Array.isArray(meta.analysis?.keyPoints)
    ? meta.analysis.keyPoints.filter((point) => typeof point === 'string').map((point) => point.trim()).filter(Boolean).slice(0, 4)
    : []
  const analysisImages = Array.isArray(meta.analysis?.images)
    ? meta.analysis.images.filter((image) => typeof image === 'string' && Boolean(image))
    : []
  scenes.push({ type: 'hook', title: meta.title, kicker: meta.kindLabel.toUpperCase() })

  if (points.length) {
    points.forEach((point, index) => {
      const image = (analysisImages.length ? analysisImages[index % analysisImages.length] : null) || meta.image || meta.screenshot || null
      scenes.push({
        type: image ? 'image' : 'text', image, title: point, body: point,
      })
    })
  } else {
    if (meta.image) scenes.push({ type: 'image', image: meta.image, title: meta.title })
    const description = meta.description || meta.analysis?.description
    if (description) scenes.push({ type: 'text', body: description })
    if (meta.screenshot && meta.kind !== 'youtube') scenes.push({ type: 'screenshot', image: meta.screenshot })
  }
  scenes.push({ type: 'outro', title: meta.hostname, body: meta.url })
  return scenes
}

// ---------- image loading (CORS-safe, with graceful failure) ----------

function loadImage(src: string, timeoutMs = 9000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    const t = setTimeout(() => resolve(null), timeoutMs)
    img.onload = () => { clearTimeout(t); resolve(img) }
    img.onerror = () => { clearTimeout(t); resolve(null) }
    img.src = src
  })
}

// ---------- canvas drawing helpers ----------

function wrapText(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number,
  maxW: number, lineH: number, maxLines: number,
): number {
  const words = text.split(/\s+/)
  let line = ''
  let lines = 0
  for (const w of words) {
    const test = line ? line + ' ' + w : w
    if (ctx.measureText(test).width > maxW && line) {
      ctx.fillText(line, x, y)
      y += lineH
      lines++
      line = w
      if (lines >= maxLines) break
    } else {
      line = test
    }
  }
  if (line && lines < maxLines) ctx.fillText(line, x, y)
  return y
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function drawCover(
  ctx: CanvasRenderingContext2D, img: HTMLImageElement,
  x: number, y: number, w: number, h: number, zoom = 1,
) {
  const scale = Math.max(w / img.width, h / img.height) * zoom
  const dw = img.width * scale
  const dh = img.height * scale
  ctx.drawImage(img, x - (dw - w) / 2, y - (dh - h) / 2, dw, dh)
}

function ease(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
}

function drawScene(
  ctx: CanvasRenderingContext2D, scene: Scene, tpl: Template,
  W: number, H: number, localT: number, sceneDur: number,
  images: Map<string, HTMLImageElement | null>,
) {
  const p = Math.min(1, localT / sceneDur)
  const e = ease(p)
  const pad = Math.round(W * 0.07)
  const isLight = tpl.id === 'minimal'

  // background gradient
  const g = ctx.createLinearGradient(0, 0, W, H)
  g.addColorStop(0, tpl.bg)
  g.addColorStop(1, tpl.bg2)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, W, H)

  // ambient glow blobs
  const blob = (bx: number, by: number, r: number, color: string, a: string) => {
    const rg = ctx.createRadialGradient(bx, by, 0, bx, by, r)
    rg.addColorStop(0, color + a)
    rg.addColorStop(1, color + '00')
    ctx.fillStyle = rg
    ctx.fillRect(bx - r, by - r, r * 2, r * 2)
  }
  blob(W * (0.85 - 0.1 * e), H * 0.15, W * 0.5, tpl.accent, isLight ? '22' : '33')
  blob(W * 0.1, H * (0.9 - 0.1 * e), W * 0.45, tpl.accent2, isLight ? '1c' : '2b')

  ctx.textBaseline = 'top'

  if (scene.type === 'hook') {
    const kicker = scene.kicker ?? 'LINK'
    ctx.font = `700 ${Math.round(H * 0.028)}px ${tpl.font}`
    ctx.fillStyle = tpl.accent
    ctx.fillText(kicker, pad, H * 0.3 - (1 - e) * 30)
    // underline bar
    ctx.fillStyle = tpl.accent2
    roundRect(ctx, pad, H * 0.3 + H * 0.045, W * 0.12 * e, Math.max(4, H * 0.008), 4)
    ctx.fill()
    ctx.font = `700 ${Math.round(H * 0.075)}px ${tpl.font}`
    ctx.fillStyle = tpl.text
    wrapText(ctx, scene.title ?? '', pad, H * 0.38, W - pad * 2, H * 0.09, 4)
    ctx.font = `500 ${Math.round(H * 0.026)}px ${tpl.font}`
    ctx.fillStyle = tpl.muted
    ctx.fillText('Tap to watch the full story →', pad, H * 0.78)
  } else if (scene.type === 'image' || scene.type === 'screenshot') {
    const img = scene.image ? images.get(scene.image) : null
    const cardX = pad, cardY = H * 0.12, cardW = W - pad * 2, cardH = H * 0.62
    ctx.save()
    roundRect(ctx, cardX, cardY, cardW, cardH, 24)
    ctx.clip()
    if (img) {
      drawCover(ctx, img, cardX, cardY, cardW, cardH, 1 + 0.08 * e)
    } else {
      const fg = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH)
      fg.addColorStop(0, tpl.accent)
      fg.addColorStop(1, tpl.accent2)
      ctx.fillStyle = fg
      ctx.fillRect(cardX, cardY, cardW, cardH)
    }
    ctx.restore()
    // caption bar
    ctx.fillStyle = isLight ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.55)'
    roundRect(ctx, cardX, cardY + cardH - H * 0.11, cardW, H * 0.11, 24)
    ctx.fill()
    ctx.font = `600 ${Math.round(H * 0.03)}px ${tpl.font}`
    ctx.fillStyle = tpl.text
    const cap = scene.type === 'screenshot' ? 'Live preview of the page' : (scene.title ?? '')
    wrapText(ctx, cap, cardX + pad * 0.5, cardY + cardH - H * 0.085, cardW - pad, H * 0.035, 2)
  } else if (scene.type === 'text') {
    ctx.font = `700 ${Math.round(H * 0.028)}px ${tpl.font}`
    ctx.fillStyle = tpl.accent
    ctx.fillText('WHAT IT IS ABOUT', pad, H * 0.2)
    ctx.font = `500 ${Math.round(H * 0.045)}px ${tpl.font}`
    ctx.fillStyle = tpl.text
    wrapText(ctx, scene.body ?? '', pad, H * 0.28, W - pad * 2, H * 0.06, 8)
  } else if (scene.type === 'outro') {
    ctx.font = `700 ${Math.round(H * 0.03)}px ${tpl.font}`
    ctx.fillStyle = tpl.accent
    ctx.fillText('VISIT THE LINK', pad, H * 0.32)
    ctx.font = `700 ${Math.round(H * 0.06)}px ${tpl.font}`
    ctx.fillStyle = tpl.text
    wrapText(ctx, scene.title ?? '', pad, H * 0.4, W - pad * 2, H * 0.07, 2)
    ctx.font = `500 ${Math.round(H * 0.028)}px ${tpl.font}`
    ctx.fillStyle = tpl.muted
    wrapText(ctx, scene.body ?? '', pad, H * 0.56, W - pad * 2, H * 0.04, 3)
    // CTA pill
    const pillW = W * 0.34, pillH = H * 0.075, pillX = pad, pillY = H * 0.74
    const pg = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY)
    pg.addColorStop(0, tpl.accent)
    pg.addColorStop(1, tpl.accent2)
    ctx.fillStyle = pg
    roundRect(ctx, pillX, pillY, pillW, pillH, pillH / 2)
    ctx.fill()
    ctx.font = `700 ${Math.round(H * 0.03)}px ${tpl.font}`
    ctx.fillStyle = isLight ? '#ffffff' : '#0a0a0a'
    ctx.textAlign = 'center'
    ctx.fillText('OPEN LINK  ↗', pillX + pillW / 2, pillY + pillH * 0.28)
    ctx.textAlign = 'left'
  }

  // progress bar
  const barY = H - Math.max(6, H * 0.012)
  ctx.fillStyle = isLight ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.15)'
  ctx.fillRect(0, barY, W, Math.max(6, H * 0.012))
  const bg2 = ctx.createLinearGradient(0, 0, W, 0)
  bg2.addColorStop(0, tpl.accent)
  bg2.addColorStop(1, tpl.accent2)
  ctx.fillStyle = bg2
  ctx.fillRect(0, barY, W * p, Math.max(6, H * 0.012))

  // watermark
  ctx.font = `600 ${Math.round(H * 0.02)}px ${tpl.font}`
  ctx.fillStyle = tpl.muted
  ctx.textAlign = 'right'
  ctx.fillText('URL2VIDEO', W - pad, H - H * 0.045)
  ctx.textAlign = 'left'
}

// ---------- main generator ----------

export interface GenerateOptions {
  meta: LinkMeta
  template: Template
  aspect: AspectId
  durationSec: number
  script?: string
  narration?: boolean
  music?: boolean
  voice?: NarrationVoiceId
  scenes?: Scene[]
  signal?: AbortSignal
  onProgress: (pct: number) => void
  onAudioProgress?: AudioProgress
}

export interface GeneratedVideo {
  blob: Blob
  srt: string
  format: 'mp4' | 'webm'
  compositor: 'webgl' | 'canvas'
  warning: string | null
}

interface RecordingCandidate {
  mimeType: string
  format: 'mp4' | 'webm'
}

function recordingCandidates(hasAudio: boolean): RecordingCandidate[] {
  return hasAudio
    ? [
        { mimeType: 'video/mp4;codecs=avc1.4d001f,mp4a.40.2', format: 'mp4' },
        { mimeType: 'video/mp4;codecs=avc1.4d001f,opus', format: 'mp4' },
        { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', format: 'mp4' },
        { mimeType: 'video/mp4;codecs=avc1.42E01E,opus', format: 'mp4' },
        { mimeType: 'video/mp4;codecs=avc1.42001E,opus', format: 'mp4' },
        { mimeType: 'video/webm;codecs=vp8,opus', format: 'webm' },
        { mimeType: 'video/webm;codecs=vp9,opus', format: 'webm' },
        { mimeType: 'video/mp4', format: 'mp4' },
        { mimeType: 'video/webm', format: 'webm' },
      ]
    : [
        { mimeType: 'video/mp4;codecs=avc1.4d001f', format: 'mp4' },
        { mimeType: 'video/mp4;codecs=avc1.42E01E', format: 'mp4' },
        { mimeType: 'video/webm;codecs=vp8', format: 'webm' },
        { mimeType: 'video/webm;codecs=vp9', format: 'webm' },
        { mimeType: 'video/webm', format: 'webm' },
        { mimeType: 'video/mp4', format: 'mp4' },
      ]
}

function audioBuffer(context: AudioContext, pcm: Float32Array, sampleRate: number): AudioBuffer {
  const buffer = context.createBuffer(1, pcm.length, sampleRate)
  buffer.getChannelData(0).set(pcm)
  return buffer
}

type FrameDrawer = (timestamp: number, requestFrame?: () => void) => void

interface FallbackRenderOptions {
  canvas: HTMLCanvasElement
  drawFrame: FrameDrawer
  durationSec: number
  audio: PreparedAudio | null
  audioContext: AudioContext | null
  signal?: AbortSignal
  onProgress: (progress: number) => void
}

interface FallbackAttemptOptions extends FallbackRenderOptions {
  candidate: RecordingCandidate | null
}

async function hasPlayableVideo(blob: Blob): Promise<boolean> {
  const url = URL.createObjectURL(blob)
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  video.style.display = 'none'
  document.body.appendChild(video)
  try {
    const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Video metadata timeout')), 3000)
      video.onloadedmetadata = () => {
        window.clearTimeout(timeout)
        resolve({ width: video.videoWidth, height: video.videoHeight })
      }
      video.onerror = () => {
        window.clearTimeout(timeout)
        reject(new Error('Video metadata could not be read'))
      }
      video.src = url
    })
    return dimensions.width > 0 && dimensions.height > 0
  } catch {
    return false
  } finally {
    video.remove()
    URL.revokeObjectURL(url)
  }
}

/** One MediaRecorder attempt; the wrapper retries with another supported format. */
async function recordFallbackAttempt({
  canvas,
  drawFrame,
  durationSec,
  audio,
  audioContext,
  signal,
  onProgress,
  candidate,
}: FallbackAttemptOptions): Promise<{ blob: Blob; format: 'mp4' | 'webm' }> {
  if (typeof MediaRecorder === 'undefined') throw new Error('Video recording is not supported in this browser')

  let canvasStream: MediaStream | null = null
  let stream: MediaStream | null = null
  let rec: MediaRecorder | null = null
  let done: Promise<Blob> | null = null
  let stopRecorder: (() => void) | null = null
  const sources: AudioBufferSourceNode[] = []
  let started = false
  let stopRequested = false

  try {
    let destination: MediaStreamAudioDestinationNode | null = null
    if (audio && audioContext && (audio.music || audio.narration)) {
      destination = audioContext.createMediaStreamDestination()
      const master = audioContext.createGain()
      master.gain.value = 0.9
      master.connect(audioContext.destination)
      master.connect(destination)

      if (audio.music) {
        const source = audioContext.createBufferSource()
        source.buffer = audioBuffer(audioContext, audio.music, audio.sampleRate)
        const gain = audioContext.createGain()
        gain.gain.value = audio.narration ? 0.22 : 0.42
        source.connect(gain)
        gain.connect(master)
        sources.push(source)
      }
      if (audio.narration) {
        const source = audioContext.createBufferSource()
        source.buffer = audioBuffer(audioContext, audio.narration, audio.sampleRate)
        const gain = audioContext.createGain()
        gain.gain.value = 1
        source.connect(gain)
        gain.connect(master)
        sources.push(source)
      }
    }

    canvasStream = (canvas as HTMLCanvasElement & { captureStream: (fps: number) => MediaStream }).captureStream(0)
    const videoTrack = canvasStream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined
    if (!videoTrack) throw new Error('Canvas video capture is not supported in this browser')
    const manualFrames = typeof videoTrack.requestFrame === 'function'
    const requestFrame = () => { if (manualFrames) videoTrack.requestFrame() }
    stream = new MediaStream([videoTrack])
    const audioTrack = destination?.stream.getAudioTracks()[0]
    if (audioTrack) stream.addTrack(audioTrack)

    // Let the browser choose bitrates. Some Chromium builds emit an empty
    // blob when both bitrate options are set on a canvas + Web Audio stream.
    rec = new MediaRecorder(
      stream,
      candidate?.mimeType ? { mimeType: candidate.mimeType } : undefined,
    )
    const chunks: Blob[] = []
    rec.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
    done = new Promise<Blob>((resolve, reject) => {
      rec!.onstop = () => {
        // A few Chromium versions dispatch the last dataavailable just after
        // stop. Wait briefly so the final audio/video chunk is not omitted.
        window.setTimeout(() => resolve(new Blob(chunks, {
          type: rec!.mimeType || 'video/webm',
        })), 100)
      }
      rec!.onerror = () => reject(new Error('Recording failed'))
    })
    done.catch(() => {})
    stopRecorder = () => {
      if (!rec || !started || stopRequested) return
      stopRequested = true
      if (rec.state !== 'inactive') rec.stop()
    }

    // Put a real frame on the canvas before starting the encoder.
    drawFrame(0, requestFrame)
    rec.start(200)
    started = true
    sources.forEach((source) => source.start())
    const start = performance.now()
    const totalMs = durationSec * 1000

    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        try {
          if (signal?.aborted) {
            reject(abortError())
            return
          }
          const elapsed = performance.now() - start
          drawFrame(elapsed / 1000, requestFrame)
          onProgress(Math.min(100, (elapsed / totalMs) * 100))
          if (elapsed < totalMs) requestAnimationFrame(tick)
          else resolve()
        } catch (error) {
          reject(error)
        }
      }
      requestAnimationFrame(tick)
    })

    if (signal?.aborted) throw abortError()
    stopRecorder()
    const blob = await done
    if (!blob.size) throw new Error('The browser produced an empty recording. Try a different browser or the hybrid API.')
    if (signal?.aborted) throw abortError()
    if (!await hasPlayableVideo(blob)) {
      throw new Error('The browser recording did not contain a playable video track')
    }
    return { blob, format: candidate?.format ?? (rec.mimeType.includes('mp4') ? 'mp4' : 'webm') }
  } finally {
    if (rec && started) {
      stopRecorder?.()
      // Always wait for the recorder to flush before closing its audio graph.
      await done?.catch(() => {})
    }
    stream?.getTracks().forEach((track) => track.stop())
    canvasStream?.getTracks().forEach((track) => track.stop())
    sources.forEach((source) => { try { source.stop() } catch { /* already stopped */ } })
  }
}

/** Compatibility path for browsers without WebCodecs or with an unavailable MP4 encoder. */
async function recordFallback(options: FallbackRenderOptions): Promise<{ blob: Blob; format: 'mp4' | 'webm' }> {
  if (typeof MediaRecorder === 'undefined') throw new Error('Video recording is not supported in this browser')
  const hasAudio = Boolean(options.audio?.music || options.audio?.narration)
  const candidates = recordingCandidates(hasAudio).filter((item) => MediaRecorder.isTypeSupported(item.mimeType))
  const attempts: Array<RecordingCandidate | null> = candidates.length ? candidates : [null]
  let lastError: unknown = null
  for (const candidate of attempts) {
    if (options.signal?.aborted) throw abortError()
    try {
      return await recordFallbackAttempt({ ...options, candidate })
    } catch (error) {
      if (options.signal?.aborted || (error as Error)?.name === 'AbortError') throw abortError()
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('The browser could not record a video')
}

export async function generateVideo(opts: GenerateOptions): Promise<GeneratedVideo> {
  const {
    meta, template, aspect, durationSec, onProgress,
    narration = true, music = true, voice = 'reuben', signal, onAudioProgress,
  } = opts
  const { w: W, h: H } = ASPECTS[aspect]
  const scenes = opts.scenes?.length ? opts.scenes : buildScenes(meta)
  const sceneDurations = scenes.map((scene) => (
    Number.isFinite(scene.duration) && Number(scene.duration) > 0
      ? Number(scene.duration)
      : durationSec / scenes.length
  ))
  const sceneStarts = sceneDurations.map((_, index) => sceneDurations
    .slice(0, index).reduce((sum, duration) => sum + duration, 0))
  const script = opts.script?.trim() || defaultNarrationScript(meta, durationSec)
  const srt = createSrt(script, durationSec)
  const captions = createCaptionCues(script, durationSec)
  const wantsAudio = narration || music

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas not supported in this browser')
  const compositor = createWebGLCompositor(W, H)
  const renderCanvas = compositor?.canvas ?? canvas

  let audioContext: AudioContext | null = null
  try {
    // Create and resume audio synchronously from the Generate click before model downloads.
    const AudioContextClass = window.AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (wantsAudio && !AudioContextClass) throw new Error('Audio recording is not supported in this browser')
    audioContext = wantsAudio && AudioContextClass ? new AudioContextClass() : null
    if (audioContext?.state === 'suspended') await audioContext.resume()

    const images = new Map<string, HTMLImageElement | null>()
    const urls = [...new Set(scenes.map((scene) => scene.image).filter(Boolean) as string[])]
    const imagesPromise = Promise.all(urls.map(async (url) => {
      images.set(url, await loadImage(url))
    }))

    const prepared = wantsAudio
      ? await prepareAudio({
          script,
          durationSec,
          narration,
          music,
          voice,
          signal,
          onProgress: onAudioProgress,
        })
      : null
    await imagesPromise
    if (signal?.aborted) throw abortError()
    if (wantsAudio && (!prepared || (!prepared.narration && !prepared.music))) {
      throw new Error('No audio could be prepared. Enable narration or music, or use the hybrid API.')
    }

    const makeFrameDrawer = (
      context: CanvasRenderingContext2D,
      width: number,
      height: number,
      activeCompositor?: WebGLCompositor,
    ): FrameDrawer => (timestamp, requestFrame) => {
      const safeTimestamp = Math.max(0, Math.min(durationSec, timestamp))
      let index = scenes.length - 1
      for (let sceneIndex = 0; sceneIndex < scenes.length; sceneIndex += 1) {
        const end = sceneStarts[sceneIndex] + sceneDurations[sceneIndex]
        if (safeTimestamp < end || sceneIndex === scenes.length - 1) {
          index = sceneIndex
          break
        }
      }
      const local = Math.max(0, safeTimestamp - sceneStarts[index])
      drawScene(context, scenes[index], template, width, height, local, sceneDurations[index], images)
      drawCaption(context, captions, safeTimestamp, width, height)
      activeCompositor?.draw(context.canvas, safeTimestamp)
      requestFrame?.()
    }
    const drawFrame = makeFrameDrawer(ctx, W, H, compositor ?? undefined)
    const renderProgress = (progress: number) => onProgress(wantsAudio ? 60 + progress * 0.4 : progress)
    let fallbackWarning: string | null = null

    // WebCodecs gives deterministic frames and a real MP4 with an audio track.
    if (typeof VideoEncoder !== 'undefined' && (!wantsAudio || typeof AudioEncoder !== 'undefined')) {
      try {
        const blob = await renderMp4({
          canvas: renderCanvas,
          drawFrame,
          durationSec,
          audio: prepared,
          audioContext,
          signal,
          onProgress: renderProgress,
        })
        if (!blob.size) throw new Error('The MP4 encoder returned an empty file')
        onProgress(100)
        return {
          blob, srt, format: 'mp4', compositor: compositor ? 'webgl' : 'canvas',
          warning: prepared?.warning ?? null,
        }
      } catch (error) {
        if ((error as Error)?.name === 'AbortError' || signal?.aborted) throw abortError()
        fallbackWarning = `MP4 encoding was unavailable (${error instanceof Error ? error.message : String(error)}); trying browser recording.`
      }
    }

    // Some Chromium MediaRecorder builds emit audio-only MP4 above roughly
    // 640×360. Keep the high-quality WebCodecs path at full size, but use a
    // smaller aspect-correct canvas only for the compatibility recorder.
    let recordingCanvas = renderCanvas
    let recordingDrawFrame = drawFrame
    let recordingWarning: string | null = null
    const maxRecordingPixels = 230400
    if (W * H > maxRecordingPixels) {
      const scale = Math.sqrt(maxRecordingPixels / (W * H))
      const recordingW = Math.max(2, Math.round((W * scale) / 2) * 2)
      const recordingH = Math.max(2, Math.round((H * scale) / 2) * 2)
      const compatibilityCanvas = document.createElement('canvas')
      compatibilityCanvas.width = recordingW
      compatibilityCanvas.height = recordingH
      const compatibilityCtx = compatibilityCanvas.getContext('2d')
      if (!compatibilityCtx) throw new Error('Canvas not supported in this browser')
      recordingCanvas = compatibilityCanvas
      recordingDrawFrame = makeFrameDrawer(compatibilityCtx, recordingW, recordingH)
      recordingWarning = `Browser recording uses a ${recordingW}×${recordingH} Canvas 2D canvas for compatibility${compositor ? '; WebGL compositing is not used on this fallback' : ''}.`
    }

    const result = await recordFallback({
      canvas: recordingCanvas,
      drawFrame: recordingDrawFrame,
      durationSec,
      audio: prepared,
      audioContext,
      signal,
      onProgress: renderProgress,
    })
    onProgress(100)
    return {
      blob: result.blob,
      srt,
      format: result.format,
      compositor: compositor && recordingCanvas === renderCanvas ? 'webgl' : 'canvas',
      warning: [fallbackWarning, recordingWarning, prepared?.warning].filter(Boolean).join(' ') || null,
    }
  } finally {
    compositor?.dispose()
    if (audioContext) await audioContext.close().catch(() => {})
  }
}
