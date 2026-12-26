import { randomUUID } from 'node:crypto'
import { QueueClient } from '@vercel/queue'
import { createJobStore } from '../../renderer/src/store.js'
import { metadataFromAnalysis } from './metadata.js'
import { analyzeVercel, publicAnalysis } from './vercelAnalysis.js'
import { parseCpuRenderInput, sanitizeAnalysis, validateCompleteAnalysis } from './cpuValidation.js'
import { ValidationError } from './validation.js'
import { readAnalysisReceipt } from './analysisReceipts.js'
import { readExplorerAnalysis } from './explorerAnalysis.js'
import { isReadOnlyExplorerJob, publicExplorerInput, publicExplorerReport } from './explorerResponse.js'

export const RENDER_QUEUE_TOPIC = process.env.RENDER_QUEUE_TOPIC || 'url2video-render'
export const RENDER_QUEUE_GROUP = process.env.RENDER_QUEUE_GROUP || 'cpu-renderer'

export function publicJob(job) {
  if (!job) return null
  const {
    outputPath, captionsPath, plan, authorizedOrigins, state, analysis, ...safe
  } = job
  // Explorer responses are allowlisted separately. Authenticated reports and
  // their input are never public, even when a read-only crawl also succeeded.
  if (job.kind === 'explore') {
    const { input, report, ...explorerSafe } = safe
    const readOnly = isReadOnlyExplorerJob(job)
    return {
      ...explorerSafe,
      input: readOnly ? publicExplorerInput(input) : null,
      report: readOnly ? publicExplorerReport(report) : null,
    }
  }
  return {
    ...safe,
    analysis: analysis ? publicAnalysis(analysis) : analysis,
    downloadUrl: job.status === 'completed' && job.kind !== 'analysis'
      ? (job.downloadUrl || job.outputUrl || null) : null,
    captionsUrl: job.status === 'completed' && job.kind !== 'analysis' ? (job.captionsUrl || null) : null,
  }
}

function queueRegion() {
  return process.env.QUEUE_REGION || 'iad1'
}

function assertAnalysisSource(analysis, expectedUrl) {
  if (!analysis) return
  try {
    const actual = new URL(analysis.sourceUrl)
    const expected = new URL(expectedUrl)
    if (actual.href !== expected.href || !['http:', 'https:'].includes(actual.protocol)
      || actual.username || actual.password || expected.username || expected.password) throw new Error('mismatch')
  } catch {
    throw new ValidationError('Analysis source URL does not match the server-observed page')
  }
}

export function createRenderQueue({ oidcToken, QueueClientClass = QueueClient } = {}) {
  // Use the same unpinned queue scope as the Daemon. Pinning to the current
  // deployment can strand a job when a production rollout replaces the worker.
  // A Function request token is passed explicitly when the SDK cannot see the
  // request context (notably with Pages Router handlers).
  return new QueueClientClass({
    region: queueRegion(), deploymentId: null,
    ...(oidcToken ? { token: oidcToken } : {}),
  })
}

async function publish(queue, job, oidcToken, queueFactory) {
  if (queue) return queue.send(RENDER_QUEUE_TOPIC, { jobId: job.id }, {
    idempotencyKey: job.id, retentionSeconds: 86_400,
  })
  const client = queueFactory({ oidcToken })
  return client.send(RENDER_QUEUE_TOPIC, { jobId: job.id }, {
    idempotencyKey: job.id, retentionSeconds: 86_400,
  })
}

/** Create a durable CPU render job and publish only its ID to the queue. */
export async function createVercelRenderJob(body, {
  oidcToken, store = createJobStore({ oidcToken }), queue = null,
  queueFactory = createRenderQueue, analyze = analyzeVercel,
} = {}) {
  // Analysis is evidence, not a browser-supplied rendering option. Always
  // discard body.analysis and use a completed analysis receipt, a separately
  // validated read-only explorer reference, or fresh server-side analysis.
  // This prevents forged profile.complete/sourceUrl claims.
  const input = parseCpuRenderInput({ ...body, analysis: undefined }, { requireProfileAnalysis: false })
  let analysis = null
  let analysisState = null
  let analysisReceiptId = null
  let explorerJobId = null
  if (input.explorerJobId) {
    const reference = await readExplorerAnalysis(store, input.explorerJobId, input.url)
    analysisState = reference.state
    analysis = sanitizeAnalysis(reference.state.analysis)
    explorerJobId = reference.job.id
  } else if (input.analysisJobId) {
    const receipt = await readAnalysisReceipt(store, input.analysisJobId, input.url, { mode: 'render' })
    analysisState = receipt.state
    analysis = sanitizeAnalysis(receipt.state.analysis)
    analysisReceiptId = receipt.id
  } else {
    const result = await analyze({ url: input.url, options: input.options })
    analysisState = result.state
    if (!result.done) {
      const error = new ValidationError('Profile analysis is still in progress; resume its cursor before rendering')
      error.status = 409
      throw error
    }
    analysis = sanitizeAnalysis(result.state.analysis)
  }
  assertAnalysisSource(analysis, analysisState?.finalUrl || input.url)
  validateCompleteAnalysis(analysis)
  const meta = metadataFromAnalysis(input.url, analysis || {})
  const now = new Date().toISOString()
  const job = {
    id: randomUUID(), kind: 'render', status: 'queued', stage: 'queued', progress: 0,
    createdAt: now, updatedAt: now, url: input.url, options: input.options,
    meta, analysis, script: input.script, voice: input.voice,
    plan: input.scenes ? { scenes: input.scenes, language: 'en', version: 3 } : null,
    analysisJobId: analysisReceiptId, explorerJobId, analysisOnly: false,
  }
  try {
    await store.put(job)
  } catch (error) {
    if (error && typeof error === 'object') error.vercelStage = 'storage'
    throw error
  }
  try {
    await publish(queue, job, oidcToken, queueFactory)
  } catch (error) {
    if (error && typeof error === 'object') error.vercelStage = 'queue'
    await store.update(job.id, { status: 'failed', stage: 'failed', error: 'The render queue could not be reached' })
    throw error
  }
  return publicJob(job)
}

export async function getVercelJob(id, store = createJobStore()) {
  return publicJob(await store.get(id))
}

export async function cancelVercelJob(id, store = createJobStore()) {
  const job = await store.get(id)
  if (!job) return null
  if (['completed', 'failed', 'canceled'].includes(job.status)) return publicJob(job)
  return publicJob(await store.update(id, { status: 'canceled', stage: 'canceled', progress: 0 }))
}
