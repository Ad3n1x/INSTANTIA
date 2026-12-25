import { analyzeVercel, vercelAnalysisResponse } from '../server/src/vercelAnalysis.js'
import { parseJobInput, ValidationError } from '../server/src/validation.js'
import { createJobStore } from '../renderer/src/store.js'
import { requestOidcToken } from '../server/src/vercelAuth.js'
import {
  analysisCursor, createAnalysisReceipt, readAnalysisReceipt, updateAnalysisReceipt,
} from '../server/src/analysisReceipts.js'

export const maxDuration = 60

export function createAnalyzeHandler({
  analyze = analyzeVercel,
  responseFactory = vercelAnalysisResponse,
  storeFactory = (req) => createJobStore({ oidcToken: requestOidcToken(req) }),
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return res.status(405).json({ error: 'Method not allowed' })
    }
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Invalid analysis payload')
      const input = parseJobInput({ ...body, url: body.url || req.query?.url })
      const store = storeFactory(req)
      let receipt = null
      let result
      if (body.cursor) {
        receipt = await readAnalysisReceipt(store, body.cursor, input.url)
        if (receipt.done) {
          const response = responseFactory({ state: receipt.state, done: true, nextCursor: null })
          response.analysisJobId = receipt.id
          response.nextCursor = null
          return res.status(200).json(response)
        }
        result = await analyze({ url: input.url, options: input.options, resumeState: receipt.state })
      } else {
        result = await analyze({ url: input.url, options: input.options })
      }
      const saved = receipt
        ? await updateAnalysisReceipt(store, receipt, result)
        : await createAnalysisReceipt(store, result, input.url)
      const response = responseFactory(result)
      response.analysisJobId = saved.id
      response.nextCursor = result.done ? null : analysisCursor(saved)
      return res.status(200).json(response)
    } catch (error) {
      if (error instanceof ValidationError) return res.status(error.status || 400).json({ error: error.message })
      if (error?.status === 409) return res.status(409).json({ error: 'Analysis receipt changed; restart analysis pagination' })
      if (error instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON payload' })
      console.error('Vercel analysis failed', error)
      return res.status(502).json({ error: 'The public page could not be analyzed. Check that it is publicly accessible.' })
    }
  }
}

export default createAnalyzeHandler()
