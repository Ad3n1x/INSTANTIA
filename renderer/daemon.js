import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { PollingQueueClient } from '@vercel/queue'
import { renderCpuJob } from './src/render.js'
import { createJobStore } from './src/store.js'
import { runWebsiteExplorer } from './src/websiteExplorer.js'
import { runQuickCartJourney } from './src/authenticatedJourney.js'

const TOPIC = process.env.RENDER_QUEUE_TOPIC || 'url2video-render'
const GROUP = process.env.RENDER_QUEUE_GROUP || 'cpu-renderer'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Convert a saved authenticated report into the existing CPU render shape. */
export function quickCartRenderJob(job, report) {
  if (!report?.plan?.scenes?.length) throw new Error('Authenticated report has no storyboard')
  const intelligence = report.intelligence || {}
  let hostname = report.sourceUrl || ''
  try { hostname = new URL(hostname).hostname } catch { /* retain source label */ }
  return {
    ...job,
    kind: 'render',
    report,
    meta: {
      title: intelligence.title || hostname || 'QuickCart website exploration',
      description: report.fixture
        ? 'Isolated QuickCart fixture journey; no live account was accessed.'
        : intelligence.description || 'Observed QuickCart pages and an authorized seller journey.',
      url: report.sourceUrl || job.url,
      hostname,
      image: intelligence.images?.[0] || null,
    },
    options: {
      durationSec: job.input?.durationSec || 18,
      template: 'cinematic', aspect: job.input?.aspect || '16:9', narration: true, music: true,
      aiClips: false, browserCapture: false,
    },
    plan: report.plan,
    analysis: {
      description: intelligence.description || '',
      keyPoints: (intelligence.observedFacts || []).map((fact) => fact.text).slice(0, 4),
      images: intelligence.images || [],
    },
    script: null,
    voice: 'reuben',
  }
}

/** Process a website exploration delivery, including the optional authenticated journey. */
export async function processExplorerMessage(message, metadata = {}, {
  store = createJobStore(), explorer = runWebsiteExplorer,
  journeyExplorer = runQuickCartJourney, renderer = renderCpuJob,
  credentials = null, otpProvider = null,
} = {}) {
  const jobId = message?.jobId
  if (typeof jobId !== 'string') throw new Error('Explorer queue message has no jobId')
  let job = await store.get(jobId)
  if (!job) throw new Error(`Explorer job ${jobId} was not found`)
  if (job.kind !== 'explore') throw new Error(`Job ${jobId} is not an explorer job`)
  const authenticated = job.input?.mode === 'quickcart-seller'
  // A failed seller mutation may already have created an account, store, or
  // product. Never submit that journey again merely because a queue redelivered.
  if (authenticated && job.status === 'failed') return job
  if (['canceled', 'completed'].includes(job.status)) return job
  const controller = new AbortController()
  const cancelMonitor = setInterval(async () => {
    try {
      const current = await store.get(jobId)
      if (current?.status === 'canceled') controller.abort()
    } catch { /* the explorer stage will surface storage errors */ }
  }, 750)
  cancelMonitor.unref?.()
  const shouldCancel = async () => (await store.get(jobId))?.status === 'canceled'
  const options = {
    store,
    signal: controller.signal,
    shouldCancel,
    onProgress: async ({ stage, progress }) => {
      if (!controller.signal.aborted) await store.update(jobId, { stage, progress })
    },
  }
  try {
    job = await store.update(jobId, { status: 'processing', stage: 'exploring', progress: 1, error: null })
    if (job.status === 'canceled' || job.status === 'completed') return job
    const renderReport = async (report) => {
      const renderJob = quickCartRenderJob(job, report)
      // Keep the durable job kind as `explore`. The renderer receives the
      // render-shaped copy, while a queue retry still finds the saved report
      // and resumes at rendering rather than repeating seller mutations.
      const { kind: renderKind, ...persistentRenderJob } = renderJob
      job = await store.update(jobId, persistentRenderJob)
      await renderer({ ...job, kind: renderKind }, options)
      return await store.update(jobId, {
        status: 'completed', stage: 'completed', progress: 100, error: null, report,
      })
    }
    if (authenticated && job.report && job.input?.createVideo !== false) return await renderReport(job.report)
    if (authenticated) {
      let publicReport
      try {
        publicReport = await explorer(job, options)
      } catch (error) {
        if (controller.signal.aborted || await shouldCancel()) throw error
        // Public crawling is evidence gathering, not a prerequisite for the
        // explicitly authorized seller journey. Keep the failure visible but
        // let the isolated journey capture its own public evidence frames.
        publicReport = {
          pages: [],
          failures: [{ url: job.url, error: 'Public exploration was unavailable' }],
          warnings: ['Public exploration was unavailable; continuing with the authorized journey.'],
        }
      }
      const report = await journeyExplorer(job, {
        ...options, publicReport,
        credentials: credentials || undefined,
        otpProvider: otpProvider || undefined,
      })
      job = await store.update(jobId, { report, stage: 'report_ready', progress: 90 })
      if (job.input?.createVideo === false) {
        return await store.update(jobId, {
          status: 'completed', stage: 'completed', progress: 100, error: null, report,
        })
      }
      return await renderReport(report)
    }
    const report = await explorer(job, options)
    return await store.update(jobId, {
      status: 'completed', stage: 'completed', progress: 100, error: null, report,
    })
  } catch (error) {
    if (controller.signal.aborted || await shouldCancel()) return await store.get(jobId)
    // Do not retry a first-time authenticated mutation blindly: sign-up may
    // already have succeeded. A saved report can safely resume at rendering.
    if (authenticated && !job.report) {
      await store.update(jobId, {
        status: 'failed', stage: 'failed', progress: 0,
        error: error instanceof Error ? error.message.slice(0, 1000) : 'Authenticated website journey failed',
      })
      return await store.get(jobId)
    }
    const deliveryCount = Number(metadata?.deliveryCount) || 1
    if (deliveryCount >= 3) {
      await store.update(jobId, {
        status: 'failed', stage: 'failed', progress: 0,
        error: error instanceof Error ? error.message.slice(0, 1000) : 'Website exploration failed',
      })
      return await store.get(jobId)
    }
    await store.update(jobId, {
      stage: 'retrying', progress: 0,
      error: error instanceof Error ? error.message.slice(0, 1000) : 'Website exploration failed; retrying',
    })
    throw error
  } finally {
    clearInterval(cancelMonitor)
    controller.abort()
  }
}

/** Process one at-least-once queue delivery. */
export async function processRenderMessage(message, metadata = {}, {
  store = createJobStore(), renderer = renderCpuJob, explorer = runWebsiteExplorer,
  journeyExplorer = runQuickCartJourney, credentials = null, otpProvider = null,
} = {}) {
  const jobId = message?.jobId
  if (typeof jobId !== 'string') throw new Error('Render queue message has no jobId')
  let job = await store.get(jobId)
  if (!job) throw new Error(`Render job ${jobId} was not found`)
  if (job.kind === 'explore') return processExplorerMessage(message, metadata, {
    store, explorer, journeyExplorer, renderer, credentials, otpProvider,
  })
  if (['canceled', 'completed', 'failed'].includes(job.status)) return job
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
  queue = null, store = createJobStore(), renderer = renderCpuJob, explorer = runWebsiteExplorer,
  journeyExplorer = runQuickCartJourney, credentials = null, otpProvider = null,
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
        processRenderMessage(message, metadata, {
          store, renderer, explorer, journeyExplorer, credentials, otpProvider,
        }), {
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
