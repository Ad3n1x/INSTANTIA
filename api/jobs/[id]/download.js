import fs from 'node:fs'
import { createJobStore } from '../../../renderer/src/store.js'
import { requestOidcToken } from '../../../server/src/vercelAuth.js'

export const maxDuration = 60

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const id = req.query?.id || new URL(req.url, 'http://local').pathname.split('/').at(-2)
    const store = createJobStore({ oidcToken: requestOidcToken(req) })
    const job = await store.get(id)
    if (!job || job.status !== 'completed' || !job.outputUrl) return res.status(404).json({ error: 'Video is not ready' })
    if (!store.localDir) {
      const signedUrl = await store.signedUrl(id, 'video')
      res.status(302)
      res.setHeader('Cache-Control', 'private, no-store')
      res.setHeader('Location', signedUrl)
      return res.end()
    }
    const filePath = store.localPath(id, 'video')
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Video artifact is missing' })
    res.status(200)
    res.setHeader('Content-Type', 'video/mp4')
    res.setHeader('Content-Disposition', `attachment; filename="url2video-${id.slice(0, 8)}.mp4"`)
    return fs.createReadStream(filePath).pipe(res)
  } catch (error) {
    console.error('Vercel video download failed', error)
    if (!res.headersSent) res.status(503).json({ error: 'Video download is not available' })
    else res.end()
  }
}
