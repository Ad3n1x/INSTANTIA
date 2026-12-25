import type { LinkMeta } from './urlTools'

export type TemplateId = 'cinematic' | 'minimal' | 'bold' | 'news'
export type AspectId = '16:9' | '9:16' | '1:1'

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
}

export interface Scene {
  type: 'hook' | 'image' | 'text' | 'screenshot' | 'outro'
  title?: string
  body?: string
  image?: string | null
  kicker?: string
}

export function buildScenes(meta: LinkMeta): Scene[] {
  const scenes: Scene[] = []
  scenes.push({ type: 'hook', title: meta.title, kicker: meta.kindLabel.toUpperCase() })
  if (meta.image) scenes.push({ type: 'image', image: meta.image, title: meta.title })
  if (meta.description) scenes.push({ type: 'text', body: meta.description })
  if (meta.screenshot && meta.kind !== 'youtube') scenes.push({ type: 'screenshot', image: meta.screenshot })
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
  onProgress: (pct: number) => void
}

export async function generateVideo(opts: GenerateOptions): Promise<Blob> {
  const { meta, template, aspect, durationSec, onProgress } = opts
  const { w: W, h: H } = ASPECTS[aspect]
  const scenes = buildScenes(meta)
  const sceneDur = durationSec / scenes.length

  // preload images
  const images = new Map<string, HTMLImageElement | null>()
  const urls = [...new Set(scenes.map((s) => s.image).filter(Boolean) as string[])]
  await Promise.all(urls.map(async (u) => images.set(u, await loadImage(u))))

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas not supported in this browser')

  const stream = (canvas as HTMLCanvasElement & { captureStream: (fps: number) => MediaStream }).captureStream(30)
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : MediaRecorder.isTypeSupported('video/webm')
      ? 'video/webm'
      : ''
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8_000_000 } : undefined)
  const chunks: Blob[] = []
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }

  const done = new Promise<Blob>((resolve, reject) => {
    rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType || 'video/webm' }))
    rec.onerror = () => reject(new Error('Recording failed'))
  })

  rec.start(200)
  const start = performance.now()
  const totalMs = durationSec * 1000

  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsed = performance.now() - start
      const idx = Math.min(scenes.length - 1, Math.floor(elapsed / 1000 / sceneDur))
      const local = elapsed / 1000 - idx * sceneDur
      drawScene(ctx, scenes[idx], template, W, H, local, sceneDur, images)
      onProgress(Math.min(100, (elapsed / totalMs) * 100))
      if (elapsed < totalMs) requestAnimationFrame(tick)
      else resolve()
    }
    requestAnimationFrame(tick)
  })

  rec.stop()
  stream.getTracks().forEach((t) => t.stop())
  onProgress(100)
  return done
}
