import { buildWebsiteIntelligence } from './websiteIntelligence.js'

const clamp = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)

function sceneDurations(total, weights) {
  const values = weights.map((weight) => Math.floor(total * weight))
  let remainder = total - values.reduce((sum, value) => sum + value, 0)
  let index = 0
  while (remainder > 0) {
    values[index % values.length] += 1
    remainder -= 1
    index += 1
  }
  return values
}

function analysisPoints(analysis) {
  if (!analysis || !Array.isArray(analysis.keyPoints)) return []
  const seen = new Set()
  return analysis.keyPoints.map((point) => clamp(point, 240)).filter((point) => {
    if (!point || seen.has(point.toLowerCase())) return false
    seen.add(point.toLowerCase())
    return true
  }).slice(0, 4)
}

/** Build the same deterministic storyboard used by the existing local worker. */
export function buildPlan(meta, options, analysis = null) {
  const title = clamp(meta.title || meta.hostname || 'Untitled link', 140)
  const description = clamp(
    meta.description || analysis?.description || `A closer look at ${meta.hostname || title}.`,
    700,
  )
  const hostname = meta.hostname || analysis?.sourceUrl || title
  const url = meta.url || analysis?.sourceUrl || ''
  const analysisImages = Array.isArray(analysis?.images) ? analysis.images.filter(Boolean) : []
  const image = meta.image || analysisImages[0] || meta.screenshot || null
  const style = {
    cinematic: 'cinematic lighting, subtle camera movement, dramatic but tasteful',
    minimal: 'clean modern editorial style, soft motion, generous negative space',
    bold: 'high-energy graphic style, bold color, dynamic camera movement',
    news: 'professional broadcast style, calm camera movement, clear information hierarchy',
  }[options.template]
  const aspect = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960], '4:5': [1080, 1350] }[options.aspect]
  const points = analysisPoints(analysis)

  if (points.length) {
    const specs = [{
      id: 'hook', type: 'hook', title,
      body: `Discover ${title}.`,
      narration: `${title}. Here is what you need to know.`,
      image,
      prompt: `${style}. Opening shot of ${title}. No text, no watermark.`,
    }]
    points.forEach((point, index) => {
      const pointImage = analysisImages.length ? analysisImages[index % analysisImages.length] : image
      specs.push({
        id: `point-${index + 1}`, type: pointImage ? 'image' : 'text',
        title: point, body: point, narration: point, image: pointImage,
        prompt: `${style}. A clear visual explanation of: ${point}. No readable text, no watermark.`,
      })
    })
    specs.push({
      id: 'outro', type: 'outro', title: hostname, body: url,
      narration: `Explore the full story at ${hostname}.`, image: null,
      prompt: `${style}. Closing shot with a calm camera push in. No text, no watermark.`,
    })
    const durations = sceneDurations(options.durationSec, specs.map(() => 1 / specs.length))
    const scenes = specs.map((spec, index) => ({
      ...spec, duration: durations[index], width: aspect[0], height: aspect[1],
    }))
    return { scenes, language: 'en', version: 2 }
  }

  const durations = sceneDurations(options.durationSec, [0.22, 0.28, 0.3, 0.2])
  const scenes = [
    {
      id: 'hook', type: 'hook', title,
      body: `Discover ${title}.`,
      narration: `${title}. Here is what you need to know.`,
      image, duration: durations[0],
      prompt: `${style}. Opening shot of ${title}. No text, no watermark.`,
    },
    {
      id: 'context', type: 'image', title: hostname,
      body: description,
      narration: description,
      image, duration: durations[1],
      prompt: `${style}. A cinematic visualization of ${title}, inspired by the source page. No readable text, no logos, no watermark.`,
    },
    {
      id: 'insight', type: 'text', title: 'The big picture',
      body: description,
      narration: description,
      image: null, duration: durations[2],
      prompt: `${style}. Abstract visual metaphor for ${title}. Slow movement, no text, no watermark.`,
    },
    {
      id: 'outro', type: 'outro', title: hostname, body: url,
      narration: `Explore the full story at ${hostname}.`,
      image: null, duration: durations[3],
      prompt: `${style}. Closing shot with a calm camera push in. No text, no watermark.`,
    },
  ].map((scene) => ({ ...scene, width: aspect[0], height: aspect[1] }))
  return { scenes, language: 'en', version: 1 }
}

/** Reuse the existing storyboard generator without inventing website claims. */
export function buildPlanFromWebsiteExploration(exploration = {}, options = {}) {
  const intelligence = exploration.intelligence || buildWebsiteIntelligence(exploration.pages)
  const sourceUrl = intelligence.sourceUrl || ''
  let hostname = sourceUrl
  try { hostname = new URL(sourceUrl).hostname } catch { /* retain the source label */ }
  const firstPage = Array.isArray(exploration.pages) ? exploration.pages[0] : null
  const meta = {
    title: intelligence.title || hostname || 'Website exploration',
    description: intelligence.description || `Observed ${hostname || 'website'} pages and visible user journeys.`,
    url: sourceUrl,
    hostname,
    image: intelligence.images[0] || firstPage?.images?.[0] || null,
  }
  const analysis = {
    description: meta.description,
    keyPoints: intelligence.observedFacts.map((fact) => fact.text).slice(0, 4),
    images: intelligence.images,
  }
  return buildPlan(meta, {
    template: 'cinematic', aspect: '16:9', durationSec: 18, ...options,
  }, analysis)
}
