import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { PollingQueueClient } from '@vercel/queue'
import { renderCpuJob } from './src/render.js'
import { createJobStore } from './src/store.js'

const TOPIC = process.env.RENDER_QUEUE_TOPIC || 'url2video-render'
const GROUP = process.env.RENDER_QUEUE_GROUP || 'cpu-renderer'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Process one at-least-once queue delivery. */
export async function processRenderMessage(message, metadata = {}, {
  store = createJobStore(), renderer = renderCpuJob,
} = {}) {
  const jobId = message?.jobId
  if (typeof jobId !== 'string') throw new Error('Render queue message has no jobId')
  let job = await store.get(jobId)
  if (!job) throw new Error(`Render job ${jobId} was not found`)
  if (['canceled', 'completed'].includes(job.status)) return job
  const controller = new AbortController()
  let lastProgress = -1
  let lastStage = ''
  const cancelMonitor = setInterval(async () => {
    try {
      const current = await store.get(jobId)
      if (current?.status === 'canceled') controller.abort()
    } catch { /* the render stage will surface storage errors */ }
  }, 750)
  cancelMonitor.unref?.()
  const shouldCancel = async () => (await store.get(jobId))?.status === 'canceled'
  try {
    job = await store.update(jobId, { status: 'processing', stage: 'claimed', progress: 1, error: null })
    if (job.status === 'canceled' || job.status === 'completed') return job
    await renderer(job, {
      store,
      signal: controller.signal,
      shouldCancel,
      onProgress: async ({ stage, progress }) => {
        if (controller.signal.aborted) return
        // Blob writes are intentionally throttled; the final state is always written.
        if (stage === lastStage && progress < lastProgress + 3 && progress < 100) return
        lastStage = stage
        lastProgress = progress
        await store.update(jobId, { stage, progress: Math.max(0, Math.min(100, progress)) })
      },
    })
    return await store.get(jobId)
  } catch (error) {
    if (controller.signal.aborted || await shouldCancel()) return await store.get(jobId)
    const deliveryCount = Number(metadata?.deliveryCount) || 1
    if (deliveryCount >= 3) {
      await store.update(jobId, {
        status: 'failed', stage: 'failed', progress: 0,
        error: error instanceof Error ? error.message.slice(0, 1000) : 'Render failed',
      })
      return await store.get(jobId)
    }
    await store.update(jobId, {
      stage: 'retrying', progress: 0,
      error: error instanceof Error ? error.message.slice(0, 1000) : 'Render failed; retrying',
    })
    throw error
  } finally {
    clearInterval(cancelMonitor)
    controller.abort()
  }
}

/** Continuous queue consumer used by the Vercel Daemon container. */
export async function runDaemon({
  queue = null, store = createJobStore(), renderer = renderCpuJob,
  port = Number(process.env.PORT || 8080), logger = console,
} = {}) {
  await store.init()
  const poller = queue || new PollingQueueClient({
    // Queue polling must use the same fixed region as the producer. VERCEL_REGION
    // can fail over to another region and would strand messages.
    region: process.env.QUEUE_REGION || 'iad1',
    // Match the producer's unpinned scope so jobs survive production rollouts.
    deploymentId: null,
  })
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, worker: 'cpu-renderer', topic: TOPIC }))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '0.0.0.0', resolve)
  })
  let stopping = false
  let active = false
  const shutdown = () => {
    if (stopping) return
    stopping = true
    server.close()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  logger.log(`CPU renderer polling ${TOPIC} as ${GROUP}`)
  while (!stopping) {
    if (active) {
      await sleep(250)
      continue
    }
    active = true
    try {
      const result = await poller.receive(TOPIC, GROUP, (message, metadata) =>
        processRenderMessage(message, metadata, { store, renderer }), {
        limit: 1, visibilityTimeoutSeconds: 1800, cursorFallback: 'earliest',
      })
      if (!result.ok) await sleep(2000)
    } catch (error) {
      logger.error('Queue poll failed; retrying', error)
      await sleep(5000)
    } finally {
      active = false
    }
  }
  await new Promise((resolve) => server.close(resolve))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDaemon().catch((error) => {
    console.error('CPU renderer daemon stopped', error)
    process.exitCode = 1
  })
}
