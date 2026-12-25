import fs from 'node:fs'
import { createJobStore } from '../../../../renderer/src/store.js'
import { requestOidcToken } from '../../../../server/src/vercelAuth.js'
import { isReadOnlyExplorerJob } from '../../../../server/src/explorerResponse.js'

export const maxDuration = 30

export function createExplorerScreenshotHandler({
  storeForRequest = (req) => createJobStore({ oidcToken: requestOidcToken(req) }),
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET')
      return res.status(405).json({ error: 'Method not allowed' })
    }
    try {
      const parts = new URL(req.url, 'http://local').pathname.split('/')
      const id = req.query?.id || parts.at(-3)
      const pageId = req.query?.page || parts.at(-1)
      const store = await storeForRequest(req)
      const job = await store.get(id)
      const page = job?.report?.pages?.find((item) => item.id === pageId && !item.private && item.screenshot?.url)
      // A job ID is not an authentication grant. Only the explicitly read-only
      // explorer may serve captures; authenticated journey screenshots stay private.
      if (!isReadOnlyExplorerJob(job) || job.status !== 'completed' || !page) {
        return res.status(404).json({ error: 'Explorer screenshot is not ready' })
      }
      if (!store.localDir) {
        const signedUrl = await store.signedExplorerUrl(id, pageId)
        res.status(302)
        res.setHeader('Cache-Control', 'private, no-store')
        res.setHeader('Location', signedUrl)
        return res.end()
      }
      const filePath = store.localExplorerPath(id, pageId)
      if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Explorer screenshot is missing' })
      res.status(200)
      res.setHeader('Content-Type', 'image/png')
      res.setHeader('Cache-Control', 'private, no-store')
      res.setHeader('Content-Disposition', `inline; filename="${id.slice(0, 8)}-${pageId}.png"`)
      return fs.createReadStream(filePath).pipe(res)
    } catch (error) {
      console.error('Vercel explorer screenshot failed', { name: error?.name || 'Error' })
      if (!res.headersSent) return res.status(503).json({ error: 'Explorer screenshot is not available' })
      return res.end()
    }
  }
}

export default createExplorerScreenshotHandler()
