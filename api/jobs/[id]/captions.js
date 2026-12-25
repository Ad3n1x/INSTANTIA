import fs from 'node:fs'
import { createJobStore } from '../../../renderer/src/store.js'
import { requestOidcToken } from '../../../server/src/vercelAuth.js'

export const maxDuration = 30

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const id = req.query?.id || new URL(req.url, 'http://local').pathname.split('/').at(-2)
    const store = createJobStore({ oidcToken: requestOidcToken(req) })
    const job = await store.get(id)
    if (!job || job.status !== 'completed' || !job.captionsUrl) return res.status(404).json({ error: 'Captions are not ready' })
    if (!store.localDir) {
      const signedUrl = await store.signedUrl(id, 'captions')
      res.status(302)
      res.setHeader('Cache-Control', 'private, no-store')
      res.setHeader('Location', signedUrl)
      return res.end()
    }
    const filePath = store.localPath(id, 'captions')
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Caption artifact is missing' })
    res.status(200)
    res.setHeader('Content-Type', 'application/x-subrip')
    res.setHeader('Content-Disposition', `attachment; filename="url2video-${id.slice(0, 8)}.srt"`)
    return fs.createReadStream(filePath).pipe(res)
  } catch (error) {
    console.error('Vercel caption download failed', error)
    if (!res.headersSent) res.status(503).json({ error: 'Caption download is not available' })
    else res.end()
  }
}
