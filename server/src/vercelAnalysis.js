import { randomUUID } from 'node:crypto'
import { buildPlan } from './plan.js'
import { metadataFromAnalysis } from './metadata.js'
import {
  canonicalUrl,
  fetchPublicHtml,
  isProfilePath,
  isProfilePost,
  keyPoints,
  profileInfo,
  profileLinks,
  unique,
  extractPage,
} from './pageReader.js'
import { ValidationError } from './validation.js'

export const VERCEL_BATCH_SIZE = 4
export const MAX_PROFILE_POSTS = 500
export const MAX_PROFILE_PAGES = 100
export const MAX_CURSOR_CHARS = 120_000

const DEFAULT_OPTIONS = {
  template: 'cinematic',
  aspect: '16:9',
  durationSec: 18,
  aiClips: true,
  narration: true,
  music: false,
  includeProfile: true,
}
const PLATFORMS = new Set(['instagram', 'tiktok', 'youtube', 'web'])

function addWarning(state, message) {
  state.analysis.warnings = unique([...state.analysis.warnings, message], 40)
}

function safeUrl(value, base) {
  try {
    const parsed = new URL(value, base)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function safeCanonical(value, base) {
  const url = safeUrl(value, base)
  return url ? canonicalUrl(url) : null
}

function emptyAnalysis(finalUrl, page) {
  return {
    sourceUrl: finalUrl,
    title: page.title,
    description: page.description,
    headings: [],
    keyPoints: [],
    images: [],
    pagesRead: 0,
    coverage: 'public-page',
    warnings: [],
    profile: null,
    sources: [],
  }
}

function profileAnalysis(profile) {
  return {
    platform: profile.platform,
    handle: profile.handle,
    posts: [],
    postLimit: null,
    complete: false,
    discoveredPosts: 0,
    failedPosts: 0,
    profilePagesRead: 1,
    profilePagesDiscovered: 1,
  }
}

function addPage(state, finalUrl, page, kind) {
  const analysis = state.analysis
  const canonicalFinal = safeCanonical(finalUrl)
  if (!canonicalFinal) throw new Error('Invalid page URL')
  if (!analysis.sources.some((item) => safeCanonical(item.url) === canonicalFinal)) {
    analysis.sources.push({ url: finalUrl, title: page.title })
  }
  analysis.headings = unique([...analysis.headings, ...page.headings], 80)
  analysis.keyPoints = unique([...analysis.keyPoints, ...keyPoints(page)], 120)
  analysis.images = unique([...analysis.images, ...page.images], 40)
  analysis.pagesRead = analysis.sources.length
  if (kind === 'root' && !analysis.title) analysis.title = page.title
  if (kind === 'root' && !analysis.description) analysis.description = page.description
  if (analysis.profile && kind === 'post'
    && !analysis.profile.posts.some((post) => safeCanonical(post.url) === canonicalFinal)) {
    analysis.profile.posts.push({ url: finalUrl, title: page.title, description: page.description })
  }
  if (analysis.profile && kind === 'profile') analysis.profile.profilePagesRead += 1
  if (page.linksTruncated) {
    state.truncated = true
    addWarning(state, 'A page contained more links than the reader can safely process; coverage is incomplete.')
  }
}

function enqueue(state, value, kind) {
  if (!state.analysis.profile) return
  const url = safeCanonical(value, state.finalUrl)
  if (!url || state.seen.includes(url)) return
  if (kind === 'post') {
    if (!isProfilePost(state.profile, url)) return
    if (state.analysis.profile.discoveredPosts >= MAX_PROFILE_POSTS) {
      state.truncated = true
      addWarning(state, `Profile post reading stopped at the safety limit of ${MAX_PROFILE_POSTS} posts.`)
      return
    }
    state.analysis.profile.discoveredPosts += 1
  } else {
    if (!isProfilePath(state.profile, url) || isProfilePost(state.profile, url)) return
    if (state.analysis.profile.profilePagesDiscovered >= MAX_PROFILE_PAGES) {
      state.truncated = true
      addWarning(state, `Profile pagination stopped at the safety limit of ${MAX_PROFILE_PAGES} profile pages.`)
      return
    }
    state.analysis.profile.profilePagesDiscovered += 1
  }
  state.seen.push(url)
  state.queue.push({ url, kind })
}

function discover(state, page, currentUrl) {
  if (!state.profile || !state.options.includeProfile || state.truncated) return
  const links = profileLinks(page, state.profile, currentUrl)
  for (const url of links.pages) enqueue(state, url, 'profile')
  for (const url of links.posts) enqueue(state, url, 'post')
}

async function initialize(url, options, fetchHtml) {
  const { finalUrl, html } = await fetchHtml(url)
  const page = extractPage(html, finalUrl)
  const requestedProfile = profileInfo(url, { profileMeta: false })
  let profile = profileInfo(finalUrl, page)
  const state = {
    v: 1,
    id: `vercel-${randomUUID()}`,
    url,
    finalUrl,
    options: { ...DEFAULT_OPTIONS, ...options },
    profile: null,
    queue: [],
    seen: [safeCanonical(finalUrl) || canonicalUrl(url)],
    analysis: emptyAnalysis(finalUrl, page),
    failed: 0,
    truncated: false,
  }
  if (requestedProfile && (!profile || profile.platform !== requestedProfile.platform || profile.handle !== requestedProfile.handle)) {
    profile = requestedProfile
    state.truncated = true
  }
  state.profile = profile
  if (profile) state.analysis.profile = profileAnalysis(profile)
  addPage(state, finalUrl, page, 'root')
  if (state.truncated) addWarning(state, 'The requested profile redirected somewhere else; profile coverage is incomplete.')
  if (!page.text && !page.description) addWarning(state, 'No readable page text was available; only metadata could be analyzed.')
  discover(state, page, finalUrl)
  return state
}

function nonnegativeInt(value, fallback = 0, max = MAX_PROFILE_POSTS + MAX_PROFILE_PAGES + 1) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.min(max, Math.floor(number)) : fallback
}

function validateCursor(cursor, expectedUrl) {
  if (typeof cursor !== 'string' || !cursor || cursor.length > MAX_CURSOR_CHARS) {
    throw new ValidationError('Invalid or too-large analysis cursor')
  }
  let state
  try { state = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) } catch {
    throw new ValidationError('Invalid analysis cursor')
  }
  return validateState(state, expectedUrl)
}

function validateState(state, expectedUrl) {
  if (!state || state.v !== 1 || state.url !== expectedUrl || !state.analysis
    || !Array.isArray(state.queue) || !Array.isArray(state.seen)
    || typeof state.id !== 'string' || !safeUrl(state.finalUrl)) {
    throw new ValidationError('Invalid analysis cursor')
  }
  const rawProfile = state.profile
  if (rawProfile !== null) {
    if (!rawProfile || typeof rawProfile !== 'object' || !PLATFORMS.has(rawProfile.platform)
      || typeof rawProfile.handle !== 'string' || typeof rawProfile.domain !== 'string'
      || typeof rawProfile.basePath !== 'string' || !state.analysis.profile
      || typeof state.analysis.profile !== 'object') {
      throw new ValidationError('Invalid analysis cursor')
    }
    const inferred = profileInfo(state.finalUrl, { profileMeta: rawProfile.platform === 'web' })
    if (!inferred || inferred.platform !== rawProfile.platform || inferred.handle !== rawProfile.handle
      || inferred.domain !== rawProfile.domain || inferred.basePath !== rawProfile.basePath) {
      throw new ValidationError('Analysis cursor profile does not match its source URL')
    }
  } else if (state.analysis.profile || state.queue.length) {
    throw new ValidationError('Invalid analysis cursor')
  }
  for (const item of state.queue) {
    if (!item || !['profile', 'post'].includes(item.kind) || typeof item.url !== 'string') {
      throw new ValidationError('Invalid analysis cursor')
    }
    let valid = false
    try {
      valid = item.kind === 'post'
        ? isProfilePost(rawProfile, item.url)
        : isProfilePath(rawProfile, item.url) && !isProfilePost(rawProfile, item.url)
    } catch { valid = false }
    if (!valid) throw new ValidationError('Analysis cursor contains a URL outside the requested profile')
  }
  const old = state.analysis
  const sources = []
  const sourceUrls = new Set()
  for (const source of Array.isArray(old.sources) ? old.sources : []) {
    const url = safeUrl(source?.url)
    if (!url || sourceUrls.has(canonicalUrl(url))) continue
    sourceUrls.add(canonicalUrl(url))
    sources.push({ url, title: String(source?.title || '').slice(0, 300) })
  }
  const images = (Array.isArray(old.images) ? old.images : [])
    .map((image) => safeUrl(image)).filter(Boolean).slice(0, 40)
  let profile = null
  if (rawProfile) {
    const oldProfile = old.profile
    const posts = []
    const postUrls = new Set()
    for (const post of Array.isArray(oldProfile.posts) ? oldProfile.posts : []) {
      const url = safeUrl(post?.url)
      if (!url || postUrls.has(canonicalUrl(url))) continue
      try {
        if (!isProfilePost(rawProfile, url)) continue
      } catch { continue }
      postUrls.add(canonicalUrl(url))
      posts.push({ url, title: String(post?.title || '').slice(0, 300), description: String(post?.description || '').slice(0, 700) })
    }
    profile = {
      platform: rawProfile.platform,
      handle: rawProfile.handle,
      posts: posts.slice(0, MAX_PROFILE_POSTS),
      postLimit: null,
      complete: false,
      discoveredPosts: nonnegativeInt(oldProfile.discoveredPosts),
      failedPosts: nonnegativeInt(oldProfile.failedPosts),
      profilePagesRead: nonnegativeInt(oldProfile.profilePagesRead, 1, MAX_PROFILE_PAGES),
      profilePagesDiscovered: nonnegativeInt(oldProfile.profilePagesDiscovered, 1, MAX_PROFILE_PAGES),
    }
  }
  state.analysis = {
    sourceUrl: safeUrl(old.sourceUrl) || state.url,
    title: String(old.title || '').slice(0, 300),
    description: String(old.description || '').slice(0, 700),
    headings: (Array.isArray(old.headings) ? old.headings : []).map((value) => String(value).slice(0, 300)).slice(0, 80),
    keyPoints: (Array.isArray(old.keyPoints) ? old.keyPoints : []).map((value) => String(value).slice(0, 240)).slice(0, 120),
    images,
    pagesRead: sources.length,
    coverage: String(old.coverage || 'public-page'),
    warnings: (Array.isArray(old.warnings) ? old.warnings : []).map((value) => String(value).slice(0, 500)).slice(0, 40),
    profile,
    sources,
  }
  state.profile = rawProfile ? {
    platform: rawProfile.platform,
    handle: rawProfile.handle,
    domain: rawProfile.domain,
    basePath: rawProfile.basePath,
  } : null
  state.seen = state.seen.filter((value) => typeof value === 'string')
    .map((value) => safeCanonical(value)).filter(Boolean).slice(0, MAX_PROFILE_POSTS + MAX_PROFILE_PAGES + 1)
  state.options = { ...DEFAULT_OPTIONS, ...(state.options && typeof state.options === 'object' ? state.options : {}) }
  if (!['cinematic', 'minimal', 'bold', 'news'].includes(state.options.template)
    || !['16:9', '9:16', '1:1', '4:5'].includes(state.options.aspect)
    || !Number.isFinite(Number(state.options.durationSec))
    || Number(state.options.durationSec) < 6 || Number(state.options.durationSec) > 60
    || typeof state.options.includeProfile !== 'boolean') {
    throw new ValidationError('Invalid analysis options in cursor')
  }
  state.options.durationSec = Math.round(Number(state.options.durationSec))
  state.failed = nonnegativeInt(state.failed)
  state.truncated = Boolean(state.truncated)
  return state
}

function encodeCursor(state) {
  const encoded = Buffer.from(JSON.stringify(state)).toString('base64url')
  if (encoded.length > MAX_CURSOR_CHARS) {
    state.truncated = true
    state.queue = []
    addWarning(state, 'The profile was too large to resume safely; coverage is incomplete.')
    return null
  }
  return encoded
}

function finalize(state) {
  const analysis = state.analysis
  if (!state.profile) {
    analysis.coverage = 'public-page'
    return
  }
  const profile = analysis.profile
  profile.postLimit = null
  if (!state.options.includeProfile) {
    analysis.coverage = 'public-profile-page'
    profile.complete = false
    addWarning(state, 'Profile post reading was disabled.')
    return
  }
  const complete = !state.truncated && state.failed === 0 && state.queue.length === 0
    && profile.discoveredPosts > 0 && profile.failedPosts === 0
    && profile.posts.length === profile.discoveredPosts
    && profile.profilePagesRead === profile.profilePagesDiscovered
  profile.complete = complete
  analysis.coverage = complete ? 'public-profile-complete' : 'public-profile-incomplete'
  if (!profile.discoveredPosts) addWarning(state, 'No readable public post links were found; JavaScript-only or login-protected posts may be missing.')
  if (state.failed && !state.truncated) addWarning(state, 'Some public profile pages or posts could not be read; coverage is incomplete.')
}

async function mapWithConcurrency(items, concurrency, callback) {
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next
      next += 1
      await callback(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()))
}

async function processBatch(state, fetchHtml, batchSize) {
  const batch = state.queue.splice(0, batchSize)
  await mapWithConcurrency(batch, 2, async (item) => {
    try {
      const { finalUrl, html } = await fetchHtml(item.url)
      if (item.kind === 'post' && !isProfilePost(state.profile, finalUrl)) throw new Error('Post redirected outside the profile')
      if (item.kind === 'profile' && !isProfilePath(state.profile, finalUrl)) throw new Error('Profile page redirected outside the profile')
      const page = extractPage(html, finalUrl)
      addPage(state, finalUrl, page, item.kind)
      if (item.kind === 'profile') discover(state, page, finalUrl)
    } catch {
      state.failed += 1
      if (state.analysis.profile && item.kind === 'post') state.analysis.profile.failedPosts += 1
      addWarning(state, 'A public profile page or post could not be read; it may be blocked or unavailable.')
    }
  })
  if (state.truncated && state.queue.length) state.queue = []
  if (state.queue.length === 0) {
    finalize(state)
    return { state, done: true, nextCursor: null }
  }
  const nextCursor = encodeCursor(state)
  if (!nextCursor) {
    state.queue = []
    finalize(state)
    return { state, done: true, nextCursor: null }
  }
  return { state, done: false, nextCursor }
}

export async function analyzeVercel({
  url,
  options = {},
  cursor = null,
  resumeState = null,
  fetchHtml = fetchPublicHtml,
  batchSize = VERCEL_BATCH_SIZE,
}) {
  if (resumeState && cursor) throw new ValidationError('Choose either an analysis cursor or server state')
  const state = resumeState
    ? validateState(resumeState, url)
    : cursor
      ? validateCursor(cursor, url)
      : await initialize(url, { ...DEFAULT_OPTIONS, ...options }, fetchHtml)
  if (!state.profile || !state.options.includeProfile || state.queue.length === 0) {
    finalize(state)
    return { state, done: true, nextCursor: null }
  }
  return processBatch(state, fetchHtml, Math.max(1, Math.min(8, Number(batchSize) || VERCEL_BATCH_SIZE)))
}

export function publicAnalysis(analysis) {
  const { text, ...safe } = analysis
  return safe
}

export function vercelAnalysisResponse(result) {
  const { state, done, nextCursor } = result
  const meta = metadataFromAnalysis(state.url, state.analysis)
  return {
    id: state.id,
    kind: 'analysis',
    status: done ? 'completed' : 'processing',
    stage: done ? 'analysis_complete' : 'analyzing_page',
    progress: done ? 100 : Math.min(95, 20 + state.analysis.pagesRead * 5),
    url: state.url,
    options: state.options,
    meta,
    plan: done ? buildPlan(meta, state.options, state.analysis) : null,
    analysis: publicAnalysis(state.analysis),
    analysisOnly: true,
    nextCursor,
  }
}
