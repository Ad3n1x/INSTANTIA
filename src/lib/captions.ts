import { captionAt, type CaptionCue } from './narration'

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

function captionLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(' ')
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line)
      line = word
    } else {
      line = candidate
    }
  }
  if (line) lines.push(line)
  return lines
}

/** Draw the same timed captions into both preview and exported video. */
export function drawCaption(
  ctx: CanvasRenderingContext2D,
  cues: CaptionCue[],
  timestamp: number,
  width: number,
  height: number,
): void {
  const text = captionAt(cues, timestamp)
  if (!text) return
  const fontSize = Math.max(20, Math.min(34, height * 0.042, width * 0.026))
  const lineHeight = fontSize * 1.3
  ctx.save()
  ctx.font = `600 ${fontSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const lines = captionLines(ctx, text, width * 0.78)
  const boxWidth = Math.min(width * 0.9, Math.max(...lines.map((line) => ctx.measureText(line).width)) + fontSize * 1.4)
  const boxHeight = lines.length * lineHeight + fontSize * 0.75
  const x = (width - boxWidth) / 2
  const y = height - boxHeight - Math.max(34, height * 0.09)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.76)'
  roundedRect(ctx, x, y, boxWidth, boxHeight, fontSize * 0.45)
  ctx.fill()
  ctx.fillStyle = '#ffffff'
  lines.forEach((line, index) => {
    ctx.fillText(line, width / 2, y + fontSize * 0.375 + lineHeight * (index + 0.5))
  })
  ctx.restore()
}
