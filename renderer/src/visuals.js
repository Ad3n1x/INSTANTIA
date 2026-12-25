import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { fetchPublicImage } from './safety.js'
import { capturePublicPage } from './browserCapture.js'
import { abortError } from './speech.js'

const PALETTES = {
  cinematic: ['#111827', '#312e81', '#0f766e'],
  minimal: ['#18181b', '#3f3f46', '#52525b'],
  bold: ['#4c1d95', '#be185d', '#f59e0b'],
  news: ['#0c4a6e', '#1e3a8a', '#0f766e'],
}

function escapeXml(value) {
  return String(value || '').replace(/[<>&"']/g, (character) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
  })[character])
}

function wrapText(value, maxCharacters, maxLines = 3) {
  const words = String(value || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  const lines = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (candidate.length > maxCharacters && line) {
      lines.push(line)
      line = word
      if (lines.length === maxLines - 1) break
    } else line = candidate
  }
  if (line && lines.length < maxLines) lines.push(line)
  if (words.join(' ').length > lines.join(' ').length && lines.length) {
    lines[lines.length - 1] = `${lines[lines.length - 1].replace(/[.,!?;:]?$/, '')}…`
  }
  return lines
}

function textSvg(lines, x, y, width, fontSize, color = '#ffffff', opacity = 1) {
  return lines.map((line, index) => `<text x="${x}" y="${y + index * fontSize * 1.18}" fill="${color}" fill-opacity="${opacity}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" font-weight="600">${escapeXml(line)}</text>`).join('')
}

function sceneSvg(scene, width, height, template, hasImage, sceneIndex = 0) {
  const palette = PALETTES[template] || PALETTES.cinematic
  const titleSize = Math.max(30, Math.round(width * (hasImage ? 0.047 : 0.058)))
  const bodySize = Math.max(20, Math.round(width * 0.026))
  const titleLines = wrapText(scene.title || 'Untitled', Math.max(12, Math.floor(width / (titleSize * 0.57))), 3)
  const bodyLines = wrapText(scene.body || '', Math.max(18, Math.floor(width / (bodySize * 0.55))), 3)
  const titleY = hasImage ? height - 190 - (titleLines.length - 1) * titleSize * 1.18 : height * 0.39
  const bodyY = titleY + titleLines.length * titleSize * 1.18 + 28
  const gradientId = `shade-${sceneIndex}`
  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#020617" stop-opacity="0.08"/>
        <stop offset="0.48" stop-color="#020617" stop-opacity="0.18"/>
        <stop offset="1" stop-color="#020617" stop-opacity="0.88"/>
      </linearGradient>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${palette[0]}"/><stop offset="0.55" stop-color="${palette[1]}"/><stop offset="1" stop-color="${palette[2]}"/>
      </linearGradient>
    </defs>
    ${hasImage ? `<rect width="${width}" height="${height}" fill="url(#${gradientId})"/>` : `<rect width="${width}" height="${height}" fill="url(#bg)"/><circle cx="${width * 0.82}" cy="${height * 0.18}" r="${width * 0.28}" fill="#ffffff" opacity="0.07"/><circle cx="${width * 0.12}" cy="${height * 0.86}" r="${width * 0.22}" fill="#ffffff" opacity="0.05"/>`}
    <rect x="${Math.round(width * 0.05)}" y="${hasImage ? height - 245 : height * 0.25}" width="${Math.round(width * 0.07)}" height="5" rx="2.5" fill="#67e8f9"/>
    ${textSvg(titleLines, Math.round(width * 0.05), titleY, width, titleSize)}
    ${bodyLines.length ? textSvg(bodyLines, Math.round(width * 0.05), bodyY, width, bodySize, '#e2e8f0', 0.9) : ''}
    <text x="${Math.round(width * 0.95)}" y="${height - 28}" text-anchor="end" fill="#e2e8f0" fill-opacity="0.72" font-family="DejaVu Sans, Arial, sans-serif" font-size="${Math.max(16, Math.round(width * 0.018))}">URL2VIDEO</text>
  </svg>`
}

async function sourceImage(url, baseUrl) {
  if (!url || !/^https?:\/\//i.test(url)) return null
  try { return await fetchPublicImage(url, baseUrl) } catch { return null }
}

/** Render source imagery or a designed placeholder for every storyboard scene. */
export async function prepareScenes(plan, meta, analysis, directory, {
  template = 'cinematic', signal, onProgress, browserCapture = false, captureUrl = null,
} = {}) {
  await fs.mkdir(directory, { recursive: true })
  const warnings = []
  const paths = []
  const baseUrl = meta.url || analysis?.sourceUrl
  let capturedPath = null
  if (browserCapture && (captureUrl || baseUrl)) {
    try {
      const capture = await capturePublicPage(captureUrl || baseUrl, {
        width: plan.scenes[0].width, height: plan.scenes[0].height,
        directory, signal,
      })
      capturedPath = capture.path
    } catch (error) {
      if (signal?.aborted) throw abortError()
      warnings.push(`Browser capture was unavailable (${error instanceof Error ? error.message : 'unknown error'}); source imagery or placeholders were used instead.`)
    }
  }
  for (let index = 0; index < plan.scenes.length; index += 1) {
    if (signal?.aborted) throw abortError()
    const scene = plan.scenes[index]
    const { width, height } = scene
    const imageUrl = scene.image || meta.image || analysis?.images?.[0] || null
    let image = null
    if (index === 0 && capturedPath) {
      try { image = await fs.readFile(capturedPath) } catch { capturedPath = null }
    }
    if (!image) image = await sourceImage(imageUrl, baseUrl)
    if (imageUrl && !image) warnings.push(`Could not read source image for scene ${index + 1}; a placeholder was used.`)
    let background
    if (image) {
      try {
        background = await sharp(image, { limitInputPixels: 50_000_000 })
          .rotate()
          .resize(width, height, { fit: 'cover', position: 'attention' })
          .modulate({ brightness: 0.78 })
          .png()
          .toBuffer()
      } catch {
        image = null
        warnings.push(`Source image for scene ${index + 1} could not be decoded; a placeholder was used.`)
      }
    }
    const overlay = Buffer.from(sceneSvg(scene, width, height, template, Boolean(image), index))
    const output = image
      ? await sharp(background).composite([{ input: overlay }]).jpeg({ quality: 88 }).toBuffer()
      : await sharp(overlay).jpeg({ quality: 90 }).toBuffer()
    const filePath = path.join(directory, `scene-${index}.jpg`)
    await fs.writeFile(filePath, output)
    paths.push(filePath)
    await onProgress?.((index + 1) / plan.scenes.length)
  }
  return { paths, warnings: [...new Set(warnings)] }
}
