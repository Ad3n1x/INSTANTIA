import express from 'express'
import cors from 'cors'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { config } from './config.js'
import { JobStore } from './store.js'
import { fetchMeta } from './metadata.js'
import { buildPlan } from './plan.js'
import { normalizeUrl, parseJobInput, ValidationError } from './validation.js'
import { listVoiceCatalog } from './voiceCatalog.js'
import { encodeWav, synthesizeProviderSpeech } from './speechProviders.js'

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)

function publicAnalysis(analysis) {
  if (!analysis) return null
  // The raw extracted document is useful to the worker but is not needed by
  // the browser. Key points, sources, and coverage are enough for the UI.
  const { text, ...safe } = analysis
  return safe
}

function publicJob(job) {
  if (!job) return null
  const { outputPath, captionsPath, analysis, claimToken, claimedAtMs, ...safe } = job
  return {
    ...safe,
    analysis: publicAnalysis(analysis),
    downloadUrl: job.status === 'completed' && job.kind !== 'analysis' ? `/api/jobs/${job.id}/download` : null,
    captionsUrl: job.status === 'completed' && job.kind !== 'analysis' && captionsPath ? `/api/jobs/${job.id}/captions` : null,
  }
}

function safeArtifactPath(artifactDir, outputPath) {
  const root = path.resolve(artifactDir)
  const resolved = path.resolve(root, outputPath)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null
  return resolved
}

function metaFromAnalysis(analysisJob) {
  const analysis = analysisJob.analysis
  const meta = { ...(analysisJob.meta || {}), url: analysisJob.url }
  for (const key of ['title', 'description']) {
    if (analysis[key]) meta[key] = analysis[key]
  }
  if (!meta.image && Array.isArray(analysis.images) && analysis.images[0]) {
    meta.image = analysis.images[0]
  }
  return meta
}

export function createApp({
  store = new JobStore(config.redisUrl),
  metadataFetcher = fetchMeta,
  artifactDir = config.artifactDir,
  workerToken = config.workerToken,
  requireWorkerAuth = config.requireWorkerAuth,
  voiceCatalog = listVoiceCatalog,
  speechSynthesizer = synthesizeProviderSpeech,
  logger = console,
} = {}) {
  const app = express()
  const workerAuthorized = (req) => {
    if (!workerToken) return !requireWorkerAuth
    return req.get('x-worker-token') === workerToken
  }
  const workerAuthRequired = (res) => {
    if (workerToken || !requireWorkerAuth) return false
    res.status(503).json({ error: 'WORKER_TOKEN must be configured before workers can claim jobs' })
    return true
  }
  app.disable('x-powered-by')
  // Same-origin browser calls need no CORS header. Cross-origin deployments
  // must explicitly set WEB_ORIGIN instead of silently allowing every site.
  app.use(cors({ origin: config.webOrigin || false }))
  app.use(express.json({ limit: '32kb' }))

  async function enqueueJob({ kind = 'render', url, options, meta, analysis = null, analysisJobId = null, plan = null }) {
    const now = new Date().toISOString()
    const job = {
      id: randomUUID(), kind, status: 'queued', stage: 'queued', progress: 0,
      createdAt: now, updatedAt: now, url, options, meta, plan, analysis,
      analysisJobId, analysisOnly: kind === 'analysis', needsAnalysis: kind === 'render' && !analysis,
    }
    await store.create(job)
    await store.enqueue(job)
    return job
  }

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, queue: store.mode, pipeline: 'hybrid', timestamp: new Date().toISOString() })
  })

  app.get('/api/voices', asyncRoute(async (req, res) => {
    res.set('cache-control', 'no-store')
    res.json(await voiceCatalog())
  }))

  app.post('/api/speech', asyncRoute(async (req, res) => {
    try {
      const speech = await speechSynthesizer(req.body?.text, { voice: req.body?.voice })
      const wav = encodeWav(speech.pcm, speech.sampleRate)
      res.set('cache-control', 'no-store')
      res.type('audio/wav').send(wav)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (/Unknown narration voice|Narration text/.test(message)) {
        return res.status(400).json({ error: message.slice(0, 300) })
      }
      if (/not configured/.test(message)) return res.status(503).json({ error: message.slice(0, 300) })
      return res.status(502).json({ error: 'Speech synthesis failed; try another voice or the on-device fallback' })
    }
  }))

  app.get('/api/meta', asyncRoute(async (req, res) => {
    const url = normalizeUrl(req.query.url)
    const meta = await metadataFetcher(url)
    res.json(meta)
  }))

  // Analyze is a separate queued operation. The worker reads public content,
  // so the browser does not need to bypass CORS or perform a large download.
  app.post('/api/analyze', asyncRoute(async (req, res) => {
    const body = req.body || {}
    const url = normalizeUrl(body.url)
    const includeProfile = body.includeProfile ?? true
    if (typeof includeProfile !== 'boolean') throw new ValidationError('includeProfile must be a boolean')
    const meta = await metadataFetcher(url)
    const job = await enqueueJob({
      kind: 'analysis', url, options: { includeProfile }, meta,
    })
    res.status(202).json(publicJob(job))
  }))

  app.post('/api/explore', (req, res) => {
    res.status(503).json({
      error: 'Website exploration requires the Vercel CPU Daemon in this environment',
      code: 'EXPLORER_NOT_CONFIGURED',
    })
  })

  app.post('/api/jobs', asyncRoute(async (req, res) => {
    const input = parseJobInput(req.body)
    let meta
    let analysis = null
    if (input.explorerJobId) {
      throw new ValidationError('Explorer analysis references require the Vercel CPU Daemon')
    }
    if (input.analysisJobId) {
      const analysisJob = await store.get(input.analysisJobId)
      if (!analysisJob || analysisJob.kind !== 'analysis' || analysisJob.status !== 'completed' || !analysisJob.analysis) {
        throw new ValidationError('Analysis is not ready')
      }
      if (analysisJob.url !== input.url) throw new ValidationError('Analysis URL does not match the render URL')
      analysis = analysisJob.analysis
      meta = metaFromAnalysis(analysisJob)
    } else {
      meta = await metadataFetcher(input.url)
    }
    const plan = input.scenes
      ? { scenes: input.scenes, language: 'en', version: 3 }
      : buildPlan(meta, input.options, analysis)
    const job = await enqueueJob({
      kind: 'render', url: input.url, options: input.options, meta, analysis,
      analysisJobId: input.analysisJobId, plan,
    })
    res.status(202).json(publicJob(job))
  }))

  app.get('/api/jobs/:id', asyncRoute(async (req, res) => {
    const job = await store.get(req.params.id)
    if (!job) return res.status(404).json({ error: 'Job not found' })
    res.json(publicJob(job))
  }))

  app.post('/api/jobs/:id/cancel', asyncRoute(async (req, res) => {
    const job = await store.get(req.params.id)
    if (!job) return res.status(404).json({ error: 'Job not found' })
    if (['completed', 'failed'].includes(job.status)) return res.json(publicJob(job))
    const updated = await store.update(job.id, { status: 'canceled', stage: 'canceled' })
    res.json(publicJob(updated))
  }))

  app.get('/api/jobs/:id/download', asyncRoute(async (req, res) => {
    const job = await store.get(req.params.id)
    if (!job || job.status !== 'completed' || job.kind === 'analysis') return res.status(404).json({ error: 'Video is not ready' })
    if (job.outputUrl) return res.redirect(job.outputUrl)
    if (!job.outputPath) return res.status(404).json({ error: 'Video artifact is missing' })
    const filePath = safeArtifactPath(artifactDir, job.outputPath)
    if (!filePath) return res.status(400).json({ error: 'Invalid artifact path' })
    try {
      const stat = await fs.stat(filePath)
      if (!stat.isFile()) throw new Error('not a file')
      res.download(filePath, `url2video-${job.id.slice(0, 8)}.mp4`)
    } catch {
      res.status(404).json({ error: 'Video artifact is missing' })
    }
  }))

  app.get('/api/jobs/:id/captions', asyncRoute(async (req, res) => {
    const job = await store.get(req.params.id)
    if (!job || job.status !== 'completed' || job.kind === 'analysis' || !job.captionsPath) {
      return res.status(404).json({ error: 'Captions are not ready' })
    }
    const filePath = safeArtifactPath(artifactDir, job.captionsPath)
    if (!filePath) return res.status(400).json({ error: 'Invalid captions path' })
    try {
      const stat = await fs.stat(filePath)
      if (!stat.isFile()) throw new Error('not a file')
      res.type('application/x-subrip').sendFile(filePath)
    } catch {
      res.status(404).json({ error: 'Captions are not ready' })
    }
  }))

  // The worker polls this endpoint. Redis makes claiming safe across API replicas.
  app.post('/api/worker/claim', asyncRoute(async (req, res) => {
    if (workerAuthRequired(res)) return
    if (!workerAuthorized(req)) return res.status(401).json({ error: 'Unauthorized worker' })
    const job = await store.claim()
    if (!job) return res.status(204).end()
    // The claim token is returned only to the authenticated worker, never to
    // the public job status endpoint.
    res.json(job)
  }))

  async function workerUpdate(req, res, retry = false) {
    if (workerAuthRequired(res)) return
    if (!workerAuthorized(req)) return res.status(401).json({ error: 'Unauthorized worker' })
    const id = req.params.id
    const current = await store.get(id)
    if (!current) return res.status(404).json({ error: 'Job not found' })
    const claimToken = req.get('x-worker-claim') || ''
    const claimRequired = Boolean(workerToken || requireWorkerAuth || current.claimToken || current.status === 'processing')
    if (claimRequired && !claimToken) {
      return res.status(409).json({ error: 'A valid worker claim token is required' })
    }
    if (claimToken && current.claimToken && current.claimToken !== claimToken) {
      return res.status(409).json({ error: 'This worker no longer owns the job claim' })
    }
    if (claimToken && current.status !== 'processing') {
      const terminal = ['completed', 'failed', 'canceled'].includes(current.status)
      if ((retry && !terminal) || (!retry && !(terminal && req.body?.status === current.status))) {
        return res.status(409).json({ error: 'The job claim is no longer active' })
      }
    }
    if (retry) {
      const updated = await store.retry(id, req.body?.error || 'Render failed; retrying', { claimToken })
      if (!updated) return res.status(404).json({ error: 'Job not found' })
      return res.json(publicJob(updated))
    }
    const allowed = [
      'status', 'stage', 'progress', 'error', 'outputPath', 'outputUrl', 'captionsPath',
      'size', 'mimeType', 'analysis', 'meta', 'plan',
    ]
    const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([key]) => allowed.includes(key)))
    if (patch.status && !['processing', 'completed', 'failed', 'canceled'].includes(patch.status)) {
      return res.status(400).json({ error: 'Invalid worker job status' })
    }
    if (patch.progress !== undefined) patch.progress = Math.max(0, Math.min(100, Number(patch.progress) || 0))
    const updated = await store.update(id, patch, { claimToken })
    if (!updated) return res.status(404).json({ error: 'Job not found' })
    res.json(publicJob(updated))
  }

  app.post('/api/worker/jobs/:id', asyncRoute(async (req, res) => workerUpdate(req, res)))
  app.post('/api/worker/jobs/:id/retry', asyncRoute(async (req, res) => workerUpdate(req, res, true)))

  app.use((error, req, res, next) => {
    if (error instanceof ValidationError) return res.status(400).json({ error: error.message })
    logger.error(error)
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Internal server error' })
  })

  return app
}
