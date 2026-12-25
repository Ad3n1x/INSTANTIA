import { readPublicPage } from '../server/src/pageReader.js'
import { metadataFromAnalysis } from '../server/src/metadata.js'
import { normalizeUrl, ValidationError } from '../server/src/validation.js'

export const maxDuration = 30

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const url = normalizeUrl(req.query.url)
    const { finalUrl, page } = await readPublicPage(url)
    return res.status(200).json(metadataFromAnalysis(url, {
      title: page.title,
      description: page.description,
      images: page.images,
      sourceUrl: finalUrl,
    }))
  } catch (error) {
    if (error instanceof ValidationError) return res.status(400).json({ error: error.message })
    console.error('Vercel metadata failed', error)
    return res.status(502).json({ error: 'Metadata could not be read from the public page' })
  }
}
