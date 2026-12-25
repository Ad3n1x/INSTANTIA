import { randomUUID } from 'node:crypto'
import { QueueClient } from '@vercel/queue'
import { createJobStore } from '../../renderer/src/store.js'
import { metadataFromAnalysis } from './metadata.js'
import { analyzeVercel } from './vercelAnalysis.js'
import { parseCpuRenderInput, sanitizeAnalysis } from './cpuValidation.js'
import { ValidationError } from './validation.js'
import { isReadOnlyExplorerJob, publicExplorerInput, publicExplorerReport } from './explorerResponse.js'

export const RENDER_QUEUE_TOPIC = process.env.RENDER_QUEUE_TOPIC || 'url2video-render'
export const RENDER_QUEUE_GROUP = process.env.RENDER_QUEUE_GROUP || 'cpu-renderer'

export function publicJob(job) {
  if (!job) return null
  const { outputPath, captionsPath, plan, authorizedOrigins, ...safe } = job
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
    downloadUrl: job.status === 'completed' && job.kind !== 'analysis'
      ? (job.downloadUrl || job.outputUrl || null) : null,
    captionsUrl: job.status === 'completed' && job.kind !== 'analysis' ? (job.captionsUrl || null) : null,
  }
}

function queueRegion() {
  return process.env.QUEUE_REGION || 'iad1'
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
  const input = parseCpuRenderInput(body)
  let analysis = input.analysis
  if (!analysis) {
    const result = await analyze({ url: input.url, options: input.options })
    if (!result.done) {
      const error = new ValidationError('Profile analysis is still in progress; resume its cursor before rendering')
      error.status = 409
      throw error
    }
    analysis = sanitizeAnalysis(result.state.analysis)
  }
  if (analysis?.profile && analysis.profile.complete !== true) {
    const error = new ValidationError('Profile coverage is incomplete; finish pagination before rendering')
    error.status = 409
    throw error
  }
  const meta = metadataFromAnalysis(input.url, analysis || {})
  const now = new Date().toISOString()
  const job = {
    id: randomUUID(), kind: 'render', status: 'queued', stage: 'queued', progress: 0,
    createdAt: now, updatedAt: now, url: input.url, options: input.options,
    meta, analysis, script: input.script, voice: input.voice,
    plan: input.scenes ? { scenes: input.scenes, language: 'en', version: 3 } : null,
    analysisJobId: null, analysisOnly: false,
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
