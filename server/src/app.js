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

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)

function publicJob(job) {
  if (!job) return null
  const { outputPath, captionsPath, ...safe } = job
  return {
    ...safe,
    downloadUrl: job.status === 'completed' ? `/api/jobs/${job.id}/download` : null,
    captionsUrl: job.status === 'completed' && captionsPath ? `/api/jobs/${job.id}/captions` : null,
  }
}

function workerAuthorized(req) {
  if (!config.workerToken) return true
  return req.get('x-worker-token') === config.workerToken
}

function safeArtifactPath(artifactDir, outputPath) {
  const root = path.resolve(artifactDir)
  const resolved = path.resolve(root, outputPath)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null
  return resolved
}

export function createApp({
  store = new JobStore(config.redisUrl),
  metadataFetcher = fetchMeta,
  artifactDir = config.artifactDir,
  logger = console,
} = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.use(cors({ origin: config.webOrigin || true }))
  app.use(express.json({ limit: '32kb' }))

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, queue: store.mode, pipeline: 'hybrid', timestamp: new Date().toISOString() })
  })

  app.get('/api/meta', asyncRoute(async (req, res) => {
    const url = normalizeUrl(req.query.url)
    const meta = await metadataFetcher(url)
    res.json(meta)
  }))

  app.post('/api/jobs', asyncRoute(async (req, res) => {
    const input = parseJobInput(req.body)
    const meta = await metadataFetcher(input.url)
    const plan = buildPlan(meta, input.options)
    const now = new Date().toISOString()
    const job = {
      id: randomUUID(), status: 'queued', stage: 'queued', progress: 0,
      createdAt: now, updatedAt: now, url: input.url, options: input.options,
      meta, plan,
    }
    await store.create(job)
    await store.enqueue(job)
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
    if (!job || job.status !== 'completed') return res.status(404).json({ error: 'Video is not ready' })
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
    if (!job || job.status !== 'completed' || !job.captionsPath) {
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
    if (!workerAuthorized(req)) return res.status(401).json({ error: 'Unauthorized worker' })
    const job = await store.claim()
    if (!job) return res.status(204).end()
    res.json(job)
  }))

  app.post('/api/worker/jobs/:id', asyncRoute(async (req, res) => {
    if (!workerAuthorized(req)) return res.status(401).json({ error: 'Unauthorized worker' })
    const allowed = ['status', 'stage', 'progress', 'error', 'outputPath', 'outputUrl', 'captionsPath', 'size', 'mimeType']
    const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([key]) => allowed.includes(key)))
    if (patch.progress !== undefined) patch.progress = Math.max(0, Math.min(100, Number(patch.progress) || 0))
    const updated = await store.update(req.params.id, patch)
    if (!updated) return res.status(404).json({ error: 'Job not found' })
    res.json(publicJob(updated))
  }))

  app.use((error, req, res, next) => {
    if (error instanceof ValidationError) return res.status(400).json({ error: error.message })
    logger.error(error)
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Internal server error' })
  })

  return app
}
