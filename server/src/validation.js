export const TEMPLATE_IDS = ['cinematic', 'minimal', 'bold', 'news']
export const ASPECT_IDS = ['16:9', '9:16', '1:1', '4:5']

export class ValidationError extends Error {
  constructor(message) {
    super(message)
    this.status = 400
  }
}

export function normalizeUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError('A URL is required')
  }
  let candidate = value.trim()
  if (candidate.length > 2048) throw new ValidationError('URL is too long')
  if (/^[a-z][a-z0-9+.-]*:/i.test(candidate) && !/^https?:\/\//i.test(candidate)) {
    throw new ValidationError('Only HTTP and HTTPS URLs are supported')
  }
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw new ValidationError('Enter a valid URL')
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new ValidationError('Only HTTP and HTTPS URLs are supported')
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    throw new ValidationError('URL must include a valid host and no credentials')
  }
  return parsed.toString()
}

const SCENE_TYPES = new Set(['hook', 'image', 'text', 'screenshot', 'outro'])
const SCENE_ID = /^[A-Za-z0-9_-]{1,80}$/

function sceneText(value, max, fallback = '') {
  return String(value ?? fallback).replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Validate an edited storyboard without trusting browser-supplied dimensions. */
export function parseStoryboard(value, { aspect, durationSec }) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) {
    throw new ValidationError('A storyboard must contain between 1 and 12 scenes')
  }
  const dimensions = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960], '4:5': [1080, 1350] }[aspect]
  const ids = new Set()
  const scenes = value.map((scene, index) => {
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
      throw new ValidationError(`Scene ${index + 1} is invalid`)
    }
    const id = scene.id == null ? `scene-${index + 1}` : sceneText(scene.id, 80)
    if (!SCENE_ID.test(id) || ids.has(id)) throw new ValidationError(`Scene ${index + 1} has an invalid or duplicate ID`)
    ids.add(id)
    const duration = Number(scene.duration)
    if (!Number.isInteger(duration) || duration < 1) {
      throw new ValidationError(`Scene ${index + 1} duration must be a positive whole second`)
    }
    let image = null
    if (scene.image !== undefined && scene.image !== null && scene.image !== '') {
      if (typeof scene.image !== 'string') throw new ValidationError(`Scene ${index + 1} image must be a URL`)
      image = normalizeUrl(scene.image)
    }
    const title = sceneText(scene.title, 240)
    const body = sceneText(scene.body, 1200)
    return {
      id,
      type: SCENE_TYPES.has(scene.type) ? scene.type : 'text',
      title,
      body,
      narration: sceneText(scene.narration, 1200, body || title),
      image,
      prompt: sceneText(scene.prompt, 500, `Cinematic visual scene for ${title || body || 'the source page'}`),
      duration,
      width: dimensions[0],
      height: dimensions[1],
    }
  })
  const total = scenes.reduce((sum, scene) => sum + scene.duration, 0)
  if (total !== durationSec) {
    throw new ValidationError(`Scene durations must add up to ${durationSec} seconds`)
  }
  return scenes
}

export function parseJobInput(body = {}) {
  if (!body || typeof body !== 'object') throw new ValidationError('Invalid job payload')
  const url = normalizeUrl(body.url)
  const template = body.template ?? 'cinematic'
  const aspect = body.aspect ?? '16:9'
  const durationSec = Number(body.durationSec ?? 18)
  if (!TEMPLATE_IDS.includes(template)) throw new ValidationError('Unknown template')
  if (!ASPECT_IDS.includes(aspect)) throw new ValidationError('Unknown aspect ratio')
  if (!Number.isFinite(durationSec) || durationSec < 6 || durationSec > 60) {
    throw new ValidationError('Duration must be between 6 and 60 seconds')
  }
  for (const key of ['aiClips', 'narration', 'music', 'includeProfile', 'browserCapture']) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') {
      throw new ValidationError(`${key} must be a boolean`)
    }
  }
  const analysisJobId = body.analysisJobId
  const explorerJobId = body.explorerJobId
  for (const [value, label] of [[analysisJobId, 'analysis'], [explorerJobId, 'explorer']]) {
    if (value !== undefined && value !== null
      && (typeof value !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(value))) {
      throw new ValidationError(`Invalid ${label} job reference`)
    }
  }
  if (analysisJobId && explorerJobId) {
    throw new ValidationError('Choose either an analysis receipt or an explorer job, not both')
  }
  const scenes = body.scenes == null ? null : parseStoryboard(body.scenes, { aspect, durationSec: Math.round(durationSec) })
  return {
    url,
    analysisJobId: analysisJobId || null,
    explorerJobId: explorerJobId || null,
    scenes,
    options: {
      template,
      aspect,
      durationSec: Math.round(durationSec),
      aiClips: body.aiClips ?? true,
      narration: body.narration ?? true,
      music: body.music ?? false,
      includeProfile: body.includeProfile ?? true,
      browserCapture: body.browserCapture ?? false,
    },
  }
}
