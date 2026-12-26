import { isReadOnlyExplorerJob, publicExplorerReport } from './explorerResponse.js'
import { likelyProfile } from './cpuValidation.js'
import { ValidationError } from './validation.js'

function sameExplorationUrl(left, right) {
  try {
    const a = new URL(left)
    const b = new URL(right)
    if (!['http:', 'https:'].includes(a.protocol) || a.protocol !== b.protocol
      || a.username || a.password || b.username || b.password) return false
    // The explorer deliberately removes query strings and fragments from its
    // durable report. The job URL remains the authoritative render source.
    a.search = ''
    a.hash = ''
    b.search = ''
    b.hash = ''
    return a.href === b.href
  } catch {
    return false
  }
}

/**
 * Convert a completed, server-observed read-only explorer job into the same
 * analysis shape used by the HTML analyzer. No browser-supplied analysis is
 * accepted here: the job and its sanitized report must both come from storage.
 */
export function analysisFromExplorerJob(job, expectedUrl) {
  if (!job || job.kind !== 'explore' || job.url !== expectedUrl
    || job.status !== 'completed' || !isReadOnlyExplorerJob(job) || likelyProfile(job.url)) return null
  const report = publicExplorerReport(job.report)
  const sourceUrl = report?.sourceUrl || report?.intelligence?.sourceUrl
  if (!report || !sourceUrl || !sameExplorationUrl(sourceUrl, job.url)
    || !Array.isArray(report.pages) || report.pages.length === 0) return null

  const pages = report.pages
  const intelligence = report.intelligence
  let hostname = job.url
  try { hostname = new URL(job.url).hostname } catch { /* normalized job URLs are valid */ }
  const analysis = {
    sourceUrl: job.url,
    title: intelligence.title || pages[0].title || hostname,
    description: intelligence.description || pages[0].description
      || `Observed ${pages.length} public ${pages.length === 1 ? 'page' : 'pages'} with read-only website exploration.`,
    headings: pages.flatMap((page) => page.headings || []).slice(0, 80),
    keyPoints: intelligence.observedFacts.map((fact) => fact.text).filter(Boolean).slice(0, 4),
    images: intelligence.images,
    pagesRead: pages.length,
    coverage: 'read-only-website-exploration',
    warnings: report.warnings,
    profile: null,
    sources: pages.map((page) => ({ url: page.url, title: page.title })),
  }
  return { url: job.url, finalUrl: job.url, analysis }
}

/** Read an explorer reference separately from revisioned analysis receipts. */
export async function readExplorerAnalysis(store, id, expectedUrl) {
  const job = await store.get(id)
  const state = analysisFromExplorerJob(job, expectedUrl)
  if (!state) {
    const error = new ValidationError('Website exploration is not complete, read-only, or available for this URL')
    error.status = 409
    throw error
  }
  return { job, state }
}
