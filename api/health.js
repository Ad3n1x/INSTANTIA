import { createJobStore } from '../renderer/src/store.js'
import { requestOidcToken } from '../server/src/vercelAuth.js'

export const maxDuration = 30

/** Vercel Daemons are production/custom-runtime features, not Preview features. */
export function cpuDaemonSupported(
  environment = process.env.VERCEL_ENV || 'development',
  override = process.env.CPU_DAEMON_ENABLED,
) {
  if (['preview', 'development', 'local'].includes(environment)) return false
  if (override === '0') return false
  if (override === '1') return true
  return Boolean(environment)
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const store = createJobStore({ oidcToken: requestOidcToken(req) })
    await store.init()
    const environment = process.env.VERCEL_ENV || 'development'
    return res.status(200).json({
      ok: true,
      mode: 'vercel-cpu-daemon',
      renderer: 'server-side-phonon-ffmpeg',
      environment,
      cpuDaemonSupported: cpuDaemonSupported(environment),
      queue: process.env.RENDER_QUEUE_TOPIC || 'url2video-render',
      storage: store.mode,
    })
  } catch (error) {
    return res.status(503).json({ ok: false, mode: 'vercel-cpu-daemon', error: error.message })
  }
}
