const text = (value, max = 300) => typeof value === 'string'
  ? value.replace(/\s+/g, ' ').trim().slice(0, max)
  : ''

const list = (value, max, itemMax = 300) => Array.isArray(value)
  ? value.map((item) => text(item, itemMax)).filter(Boolean).slice(0, max)
  : []

const integer = (value, fallback, min, max) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
}

/** Only absolute public HTTP(S) URLs are useful as evidence in a response. */
function publicUrl(value, max = 2048) {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const parsed = new URL(value)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().slice(0, max)
  } catch {
    return null
  }
}

/** Never return a Blob signature or an arbitrary internal URL to the browser. */
function explorerRoute(value) {
  if (typeof value !== 'string') return null
  try {
    const parsed = new URL(value, 'https://local.invalid')
    if (parsed.origin !== 'https://local.invalid') return null
    if (!/^\/api\/jobs\/[A-Za-z0-9-]{1,100}\/explorer\/[A-Za-z0-9-]{1,80}$/.test(parsed.pathname)) return null
    return parsed.pathname
  } catch {
    return null
  }
}

const SCENE_TYPES = new Set(['hook', 'image', 'text', 'screenshot', 'outro'])
const SCENE_ID = /^[A-Za-z0-9_-]{1,80}$/

function publicScene(scene, index) {
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return null
  const requestedId = text(scene.id, 80)
  const id = SCENE_ID.test(requestedId) ? requestedId : `scene-${index + 1}`
  return {
    id,
    type: SCENE_TYPES.has(scene.type) ? scene.type : 'text',
    title: text(scene.title, 240),
    body: text(scene.body, 1200),
    narration: text(scene.narration, 1200) || text(scene.body, 1200) || text(scene.title, 240),
    image: publicUrl(scene.image),
    prompt: text(scene.prompt, 500),
    duration: integer(scene.duration, 1, 1, 60),
  }
}

/**
 * Allowlist the public, read-only report instead of serializing the daemon's
 * internal page observations. In particular, raw page text, form definitions,
 * credentials, private screenshots, and signed Blob URLs never cross this API.
 */
export function publicExplorerReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return null
  if (report.mode !== 'read-only' || report.formSubmissions !== 0) return null
  const intelligence = report.intelligence && typeof report.intelligence === 'object'
    ? report.intelligence
    : {}
  const pages = Array.isArray(report.pages) ? report.pages.slice(0, 5).map((page, index) => {
    if (!page || typeof page !== 'object') return null
    const url = publicUrl(page.url) || publicUrl(page.requestedUrl)
    if (!url) return null
    const screenshotUrl = explorerRoute(page.screenshot?.url)
    return {
      id: text(page.id, 80) || `page-${index + 1}`,
      url,
      requestedUrl: publicUrl(page.requestedUrl) || url,
      depth: integer(page.depth, 0, 0, 2),
      title: text(page.title, 200),
      description: text(page.description, 700),
      headings: list(page.headings, 40, 240),
      screenshot: screenshotUrl ? { url: screenshotUrl, size: integer(page.screenshot?.size, 0, 0, 4 * 1024 * 1024) } : null,
    }
  }).filter(Boolean) : []
  const facts = Array.isArray(intelligence.observedFacts) ? intelligence.observedFacts.slice(0, 24).map((fact) => ({
    text: text(fact?.text, 300),
    sourceUrl: publicUrl(fact?.sourceUrl),
  })).filter((fact) => fact.text) : []
  const features = Array.isArray(intelligence.featureCandidates) ? intelligence.featureCandidates.slice(0, 16).map((feature) => ({
    name: text(feature?.name, 140),
    sourceUrl: publicUrl(feature?.sourceUrl),
  })).filter((feature) => feature.name) : []
  const navigation = Array.isArray(intelligence.navigationPaths) ? intelligence.navigationPaths.slice(0, 24).map((path) => ({
    url: publicUrl(path?.url),
    sourceUrl: publicUrl(path?.sourceUrl),
  })).filter((path) => path.url) : []
  const colors = Array.isArray(intelligence.branding?.colors)
    ? intelligence.branding.colors.map((color) => text(color, 40).toLowerCase()).filter((color) => /^#[0-9a-f]{6}$/.test(color)).slice(0, 8)
    : []
  const images = Array.isArray(intelligence.images)
    ? intelligence.images.map((image) => publicUrl(image)).filter(Boolean).slice(0, 12)
    : []
  const scenes = Array.isArray(report.plan?.scenes) ? report.plan.scenes.slice(0, 12).map(publicScene).filter(Boolean) : []
  return {
    mode: 'read-only',
    sourceUrl: publicUrl(report.sourceUrl) || publicUrl(intelligence.sourceUrl),
    pages,
    failures: Array.isArray(report.failures) ? report.failures.slice(0, 5).map((failure) => ({
      url: publicUrl(failure?.url) || text(failure?.url, 2048) || 'authorized page',
      error: text(failure?.error, 500),
    })) : [],
    intelligence: {
      sourceUrl: publicUrl(intelligence.sourceUrl) || publicUrl(report.sourceUrl),
      title: text(intelligence.title, 200) || null,
      description: text(intelligence.description, 700) || null,
      observedFacts: facts,
      featureCandidates: features,
      navigationPaths: navigation,
      branding: { colors },
      images,
      audience: null,
      sellingPoints: [],
      assumptions: list(intelligence.assumptions, 8, 300),
    },
    plan: { scenes },
    formSubmissions: 0,
    warnings: list(report.warnings, 20, 500),
  }
}

/** Recognize explicit read-only jobs and safe pre-mode-migration read-only reports. */
export function isReadOnlyExplorerJob(job) {
  if (job?.kind !== 'explore') return false
  if (job.input?.mode === 'read-only') return true
  return !job.input?.mode && job.report?.mode === 'read-only' && job.report.formSubmissions === 0
}

/** Expose only bounded options for a read-only job; authenticated input is private. */
export function publicExplorerInput(input) {
  if (!input || typeof input !== 'object' || input.mode !== 'read-only') return null
  return {
    mode: 'read-only',
    aspect: ['16:9', '9:16', '1:1', '4:5'].includes(input.aspect) ? input.aspect : '16:9',
    maxPages: integer(input.maxPages, 3, 1, 5),
    maxDepth: integer(input.maxDepth, 1, 0, 2),
    viewport: ['desktop', 'mobile', 'tablet'].includes(input.viewport) ? input.viewport : 'desktop',
    includeImages: input.includeImages !== false,
  }
}
