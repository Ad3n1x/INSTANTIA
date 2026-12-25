export const MAX_SCRIPT_CHARS = 12_000

export function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function words(value) {
  const text = cleanText(value)
  return text ? text.split(' ') : []
}

function sentence(value, maxWords = Number.POSITIVE_INFINITY) {
  const parts = words(value)
  const clipped = parts.slice(0, Math.max(1, maxWords)).join(' ')
  if (!clipped) return ''
  return /[.!?]$/.test(clipped) ? clipped : `${clipped}.`
}

/** A bounded, server-generated script when the browser did not supply one. */
export function defaultScript(meta, durationSec, analysis = null) {
  const maxWords = Math.max(12, Math.floor(Number(durationSec) * 3.1))
  const hostname = cleanText(meta.hostname) || 'this link'
  const title = cleanText(meta.title) || hostname
  const points = (Array.isArray(analysis?.keyPoints) ? analysis.keyPoints : [])
    .map(cleanText).filter(Boolean).slice(0, 3)
  const description = cleanText(meta.description || analysis?.description)
  const cta = `Visit ${hostname} to learn more.`
  const candidates = [
    [sentence(title, Math.max(3, Math.floor(maxWords * 0.3))), ...points.map((point) => sentence(point, 18)), cta],
    [sentence(title, Math.max(3, Math.floor(maxWords * 0.3))), sentence(description, Math.floor(maxWords * 0.45)), cta],
    [sentence(title), cta],
  ]
  for (const candidate of candidates) {
    const text = candidate.filter(Boolean).join(' ')
    if (words(text).length <= maxWords) return text
  }
  return cta
}

export function normalizeScript(value, fallback) {
  const script = cleanText(value || fallback)
  if (!script) throw new Error('A narration script is required')
  if (script.length > MAX_SCRIPT_CHARS) throw new Error(`Narration script is limited to ${MAX_SCRIPT_CHARS} characters`)
  return script
}

/** Split on sentence punctuation without splitting domains or decimal numbers. */
export function splitScriptSentences(script) {
  const text = cleanText(script)
  const parts = []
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

function srtTime(seconds) {
  const totalMs = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(totalMs / 3_600_000)
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000)
  const secs = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

function assTime(seconds) {
  const total = Math.max(0, seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = Math.floor(total % 60)
  const centiseconds = Math.floor((total % 1) * 100)
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}`
}

export function createCaptionCues(script, durationSec) {
  const sentences = splitScriptSentences(script)
  const captions = sentences.flatMap((value) => {
    const parts = words(value)
    const chunks = []
    for (let index = 0; index < parts.length; index += 9) chunks.push(parts.slice(index, index + 9).join(' '))
    return chunks
  })
  if (!captions.length) return []
  const totalWords = captions.reduce((sum, caption) => sum + Math.max(1, words(caption).length), 0)
  const duration = Math.max(0.1, Number(durationSec))
  let elapsed = 0
  return captions.map((text, index) => {
    const start = elapsed
    const end = index === captions.length - 1
      ? duration
      : start + (duration * Math.max(1, words(text).length)) / totalWords
    elapsed = end
    return { text, start, end }
  })
}

export function createSrt(script, durationSec) {
  return createCaptionCues(script, durationSec).map((cue, index) =>
    `${index + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}\n`,
  ).join('\n')
}

function assText(value) {
  return cleanText(value).replace(/([{}])/g, '\\$1')
}

/** ASS is understood by FFmpeg's libass filter and keeps caption timing exact. */
export function createAss(script, durationSec, width, height) {
  const cues = createCaptionCues(script, durationSec)
  const fontSize = Math.max(28, Math.round(height * (height > width ? 0.052 : 0.066)))
  const header = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\n\n`
    + `[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n`
    + `Style: Caption,DejaVu Sans,${fontSize},&H00FFFFFF,&H000000FF,&H00101010,&H80101010,0,0,0,0,100,100,0,0,1,2,0,2,48,48,34,1\n\n`
    + '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
  const events = cues.map((cue) => `Dialogue: 0,${assTime(cue.start)},${assTime(cue.end)},Caption,,0,0,0,,${assText(cue.text)}`).join('\n')
  return `${header}${events}\n`
}
