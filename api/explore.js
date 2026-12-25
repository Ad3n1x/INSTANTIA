import { timingSafeEqual } from 'node:crypto'
import { createVercelExplorerJob } from '../server/src/explorerJobs.js'
import { ValidationError } from '../server/src/validation.js'
import { requestOidcToken } from '../server/src/vercelAuth.js'

export const maxDuration = 60

function requestHeader(req, name) {
  const headers = req.headers || {}
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name)
  const value = key ? headers[key] : undefined
  return Array.isArray(value) ? value[0] : value
}

function journeyKeyMatches(supplied, expected) {
  if (!supplied || !expected) return false
  const left = Buffer.from(String(supplied))
  const right = Buffer.from(String(expected))
  return left.length === right.length && timingSafeEqual(left, right)
}

export function createExploreHandler({
  createJob = createVercelExplorerJob,
  journeyKey = process.env.QUICKCART_JOURNEY_KEY,
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return res.status(405).json({ error: 'Method not allowed' })
    }
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})
      if (body?.mode === 'quickcart-seller') {
        if (!journeyKey) {
          return res.status(503).json({ error: 'Authenticated website journeys are not configured', code: 'QUICKCART_AUTH_NOT_CONFIGURED' })
        }
        const supplied = requestHeader(req, 'x-url2video-journey-key')
        if (!journeyKeyMatches(supplied, journeyKey)) {
          return res.status(403).json({ error: 'Authenticated website journeys require authorization', code: 'QUICKCART_AUTH_UNAUTHORIZED' })
        }
      }
      const job = await createJob(body, { oidcToken: requestOidcToken(req) })
      return res.status(202).json(job)
    } catch (error) {
      if (error instanceof ValidationError) return res.status(error.status || 400).json({ error: error.message })
      if (error?.code === 'EXPLORER_NOT_CONFIGURED' || error?.code === 'EXPLORER_ORIGIN_NOT_ALLOWED' || error?.code === 'EXPLORER_INVALID_ORIGIN' || error?.code === 'EXPLORER_INVALID_VIEWPORT') {
        return res.status(error.status || 403).json({ error: error.message, code: error.code })
      }
      if (error instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON payload' })
      const stage = error?.vercelStage || (/queue/i.test(String(error?.message || '')) ? 'queue' : 'storage')
      console.error('Vercel explorer enqueue failed', { stage, name: error?.name || 'Error' })
      return res.status(503).json({
        error: 'Vercel explorer storage or queue is not configured', stage,
      })
    }
  }
}

export default createExploreHandler()
