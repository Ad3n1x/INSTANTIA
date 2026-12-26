import { parseJobInput, ValidationError } from './validation.js'
import { PHONON_VOICES, parseVoiceId } from './voiceCatalog.js'

export const CPU_VOICES = PHONON_VOICES.map((voice) => voice.id)
export const CPU_SCRIPT_LIMIT = 12_000

const text = (value, max) => String(value ?? '').slice(0, max)
const list = (value, max, itemMax = 300) => Array.isArray(value)
  ? value.map((item) => text(item, itemMax)).filter(Boolean).slice(0, max)
  : []

export function likelyProfile(value) {
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/^www\./, '').toLowerCase()
    const parts = url.pathname.split('/').filter(Boolean)
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
      return parts.length === 1 && !['p', 'reel', 'tv', 'explore', 'accounts'].includes(parts[0])
    }
    if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
      return parts.length === 1 && parts[0].startsWith('@')
    }
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
      return (parts[0]?.startsWith('@')) || ['channel', 'c', 'user'].includes(parts[0])
    }
  } catch { /* the normalized URL was already validated */ }
  return false
}

/** Keep only the analysis fields needed by the renderer, never raw page text. */
export function sanitizeAnalysis(value) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('Invalid analysis payload')
  const profile = value.profile && typeof value.profile === 'object' && !Array.isArray(value.profile)
    ? {
      platform: text(value.profile.platform, 30),
      handle: text(value.profile.handle, 200),
      posts: Array.isArray(value.profile.posts) ? value.profile.posts.slice(0, 500).map((post) => ({
        url: text(post?.url, 2048), title: text(post?.title, 300), description: text(post?.description, 700),
      })).filter((post) => post.url) : [],
      postLimit: value.profile.postLimit === null ? null : 0,
      complete: value.profile.complete === true,
      discoveredPosts: Number.isFinite(Number(value.profile.discoveredPosts)) ? Math.max(0, Math.floor(Number(value.profile.discoveredPosts))) : 0,
      failedPosts: Number.isFinite(Number(value.profile.failedPosts)) ? Math.max(0, Math.floor(Number(value.profile.failedPosts))) : 0,
      profilePagesRead: Number.isFinite(Number(value.profile.profilePagesRead)) ? Math.max(0, Math.floor(Number(value.profile.profilePagesRead))) : 0,
      profilePagesDiscovered: Number.isFinite(Number(value.profile.profilePagesDiscovered)) ? Math.max(0, Math.floor(Number(value.profile.profilePagesDiscovered))) : 0,
    }
    : null
  return {
    sourceUrl: text(value.sourceUrl, 2048),
    title: text(value.title, 300),
    description: text(value.description, 700),
    headings: list(value.headings, 80),
    keyPoints: list(value.keyPoints, 120, 240),
    images: list(value.images, 40, 2048),
    pagesRead: Number.isFinite(Number(value.pagesRead)) ? Math.max(0, Math.floor(Number(value.pagesRead))) : 0,
    coverage: text(value.coverage, 80) || 'public-page',
    warnings: list(value.warnings, 40, 500),
    profile,
    sources: Array.isArray(value.sources) ? value.sources.slice(0, 600).map((source) => ({
      url: text(source?.url, 2048), title: text(source?.title, 300),
    })).filter((source) => source.url) : [],
  }
}

export function validateCompleteAnalysis(analysis) {
  if (!analysis?.profile) return
  const profile = analysis.profile
  const consistent = profile.complete === true
    && Array.isArray(profile.posts)
    && profile.failedPosts === 0
    && profile.discoveredPosts > 0
    && profile.posts.length === profile.discoveredPosts
    && profile.profilePagesRead === profile.profilePagesDiscovered
    && analysis.coverage === 'public-profile-complete'
  if (!consistent) {
    const error = new ValidationError('Profile coverage is incomplete or inconsistent; finish pagination before rendering')
    error.status = 409
    throw error
  }
}

export function parseCpuRenderInput(body = {}, { requireProfileAnalysis = true } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Invalid render payload')
  // AI clips are deliberately not accepted by the CPU pipeline. The UI hides
  // this option and the renderer uses source images/placeholders instead.
  const input = parseJobInput({ ...body, aiClips: false })
  const requestedVoice = body.voice ?? 'reuben'
  const parsedVoice = parseVoiceId(requestedVoice)
  if (!parsedVoice) throw new ValidationError('Unknown narration voice')
  const voice = parsedVoice.id
  if (body.script !== undefined && body.script !== null && typeof body.script !== 'string') {
    throw new ValidationError('Narration script must be text')
  }
  const script = body.script == null || body.script === '' ? null : body.script
  if (script && script.length > CPU_SCRIPT_LIMIT) throw new ValidationError(`Narration script is limited to ${CPU_SCRIPT_LIMIT} characters`)
  const analysis = sanitizeAnalysis(body.analysis)
  if (requireProfileAnalysis && !analysis && likelyProfile(input.url)) {
    const error = new ValidationError('Complete public profile analysis is required before rendering this profile')
    error.status = 409
    throw error
  }
  if (requireProfileAnalysis) validateCompleteAnalysis(analysis)
  return { ...input, voice, script, analysis }
}
