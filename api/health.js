import { createJobStore } from '../renderer/src/store.js'
import { requestOidcToken } from '../server/src/vercelAuth.js'

export const maxDuration = 30

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const store = createJobStore({ oidcToken: requestOidcToken(req) })
    await store.init()
    return res.status(200).json({
      ok: true,
      mode: 'vercel-cpu-daemon',
      renderer: 'server-side-phonon-ffmpeg',
      queue: process.env.RENDER_QUEUE_TOPIC || 'url2video-render',
      storage: store.mode,
    })
  } catch (error) {
    return res.status(503).json({ ok: false, mode: 'vercel-cpu-daemon', error: error.message })
  }
}
