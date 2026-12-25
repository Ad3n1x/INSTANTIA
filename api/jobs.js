import { createVercelRenderJob } from '../server/src/vercelJobs.js'
import { ValidationError } from '../server/src/validation.js'

export const maxDuration = 60

export function createJobsHandler({ createJob = createVercelRenderJob } = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return res.status(405).json({ error: 'Method not allowed' })
    }
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})
      const job = await createJob(body)
      return res.status(202).json(job)
    } catch (error) {
      if (error instanceof ValidationError) return res.status(error.status || 400).json({ error: error.message })
      if (error instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON payload' })
      console.error('Vercel render enqueue failed', error)
      const message = String(error?.message || '')
      if (/Blob|storage|queue/i.test(message)) return res.status(503).json({ error: 'Vercel render storage or queue is not configured' })
      return res.status(502).json({ error: 'The render job could not be queued' })
    }
  }
}

export default createJobsHandler()
