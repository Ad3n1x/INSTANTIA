import { randomUUID } from 'node:crypto'
import { createJobStore } from '../../renderer/src/store.js'
import { parseAuthorizedExplorerInput } from './explorerValidation.js'
import { createRenderQueue, publicJob, RENDER_QUEUE_TOPIC } from './vercelJobs.js'

/** Create a durable read-only explorer job and publish only its ID. */
export async function createVercelExplorerJob(body, {
  oidcToken,
  store = createJobStore({ oidcToken }),
  queue = null,
  queueFactory = createRenderQueue,
  allowedOrigins = process.env.EXPLORER_ALLOWED_ORIGINS,
} = {}) {
  const { authorizedOrigins, url, ...input } = parseAuthorizedExplorerInput(body, allowedOrigins)
  const now = new Date().toISOString()
  const job = {
    id: randomUUID(),
    kind: 'explore',
    status: 'queued',
    stage: 'queued',
    progress: 0,
    createdAt: now,
    updatedAt: now,
    url,
    input,
    authorizedOrigins,
  }
  try {
    await store.put(job)
  } catch (error) {
    if (error && typeof error === 'object') error.vercelStage = 'storage'
    throw error
  }
  try {
    const client = queue || queueFactory({ oidcToken })
    await client.send(RENDER_QUEUE_TOPIC, { jobId: job.id }, {
      idempotencyKey: job.id, retentionSeconds: 86_400,
    })
  } catch (error) {
    if (error && typeof error === 'object') error.vercelStage = 'queue'
    await store.update(job.id, {
      status: 'failed', stage: 'failed', error: 'The explorer queue could not be reached',
    }).catch(() => {})
    throw error
  }
  return publicJob(job)
}
