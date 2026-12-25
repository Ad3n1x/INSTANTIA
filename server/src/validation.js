export const TEMPLATE_IDS = ['cinematic', 'minimal', 'bold', 'news']
export const ASPECT_IDS = ['16:9', '9:16', '1:1']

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
  for (const key of ['aiClips', 'narration', 'music', 'includeProfile']) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') {
      throw new ValidationError(`${key} must be a boolean`)
    }
  }
  const analysisJobId = body.analysisJobId
  if (analysisJobId !== undefined && analysisJobId !== null
    && (typeof analysisJobId !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(analysisJobId))) {
    throw new ValidationError('Invalid analysis job reference')
  }
  return {
    url,
    analysisJobId: analysisJobId || null,
    options: {
      template,
      aspect,
      durationSec: Math.round(durationSec),
      aiClips: body.aiClips ?? true,
      narration: body.narration ?? true,
      music: body.music ?? false,
      includeProfile: body.includeProfile ?? true,
    },
  }
}
