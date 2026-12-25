import { createVercelRenderJob } from '../server/src/vercelJobs.js'
import { ValidationError } from '../server/src/validation.js'
import { requestOidcToken } from '../server/src/vercelAuth.js'

export const maxDuration = 60

export function createJobsHandler({ createJob = createVercelRenderJob } = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return res.status(405).json({ error: 'Method not allowed' })
    }
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})
      const job = await createJob(body, { oidcToken: requestOidcToken(req) })
      return res.status(202).json(job)
    } catch (error) {
      if (error instanceof ValidationError) return res.status(error.status || 400).json({ error: error.message })
      if (error instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON payload' })
      const message = String(error?.message || '')
      const stage = error?.vercelStage || (/queue/i.test(message) ? 'queue' : 'storage')
      const reason = /oidc|token|credential|auth|unauthor/i.test(message) ? 'authentication' : 'unavailable'
      if (error?.vercelStage || /Blob|storage|queue|OIDC|credential/i.test(message)) {
        console.error('Vercel render enqueue failed', { stage, reason, name: error?.name || 'Error' })
        return res.status(503).json({
          error: 'Vercel render storage or queue is not configured', stage, reason,
        })
      }
      console.error('Vercel render enqueue failed', error)
      return res.status(502).json({ error: 'The render job could not be queued' })
    }
  }
}

export default createJobsHandler()
