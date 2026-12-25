import { getVercelJob } from '../../server/src/vercelJobs.js'
import { requestOidcToken } from '../../server/src/vercelAuth.js'
import { createJobStore } from '../../renderer/src/store.js'

export const maxDuration = 30

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const id = req.query?.id || new URL(req.url, 'http://local').pathname.split('/').pop()
    const job = await getVercelJob(id, createJobStore({ oidcToken: requestOidcToken(req) }))
    if (!job) return res.status(404).json({ error: 'Job not found' })
    return res.status(200).json(job)
  } catch (error) {
    console.error('Vercel job lookup failed', error)
    return res.status(503).json({ error: 'Job storage is not available' })
  }
}
