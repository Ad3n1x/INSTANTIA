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

/**
 * A deterministic storyboard is the safe default. A worker can replace the
 * narration and prompts with an LLM response without changing the job API.
 */
export function buildPlan(meta, options) {
  const title = clamp(meta.title || meta.hostname || 'Untitled link', 140)
  const description = clamp(meta.description || `A closer look at ${meta.hostname || title}.`, 700)
  const image = meta.image || meta.screenshot || null
  const style = {
    cinematic: 'cinematic lighting, subtle camera movement, dramatic but tasteful',
    minimal: 'clean modern editorial style, soft motion, generous negative space',
    bold: 'high-energy graphic style, bold color, dynamic camera movement',
    news: 'professional broadcast style, calm camera movement, clear information hierarchy',
  }[options.template]
  const aspect = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960] }[options.aspect]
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
      id: 'context', type: 'image', title: meta.hostname || title,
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
      id: 'outro', type: 'outro', title: meta.hostname || title,
      body: meta.url,
      narration: `Explore the full story at ${meta.hostname || title}.`,
      image: null, duration: durations[3],
      prompt: `${style}. Closing shot with a calm camera push in. No text, no watermark.`,
    },
  ].map((scene) => ({ ...scene, width: aspect[0], height: aspect[1] }))
  return { scenes, language: 'en', version: 1 }
}
