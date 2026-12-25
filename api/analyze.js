import { analyzeVercel, vercelAnalysisResponse } from '../server/src/vercelAnalysis.js'
import { normalizeUrl, parseJobInput, ValidationError } from '../server/src/validation.js'

export const maxDuration = 60

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})
    const input = parseJobInput({ ...body, url: body.url || req.query?.url })
    const result = await analyzeVercel({
      url: input.url,
      options: input.options,
      cursor: body.cursor || null,
    })
    return res.status(200).json(vercelAnalysisResponse(result))
  } catch (error) {
    if (error instanceof ValidationError) return res.status(400).json({ error: error.message })
    if (error instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON payload' })
    console.error('Vercel analysis failed', error)
    return res.status(502).json({ error: 'The public page could not be analyzed. Check that it is publicly accessible.' })
  }
}
