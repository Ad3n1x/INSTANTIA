import { listVoiceCatalog } from '../server/src/voiceCatalog.js'

export const maxDuration = 30

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const catalog = await listVoiceCatalog()
    res.setHeader('cache-control', 'no-store')
    return res.status(200).json(catalog)
  } catch {
    return res.status(503).json({ error: 'Voice catalog is temporarily unavailable' })
  }
}
