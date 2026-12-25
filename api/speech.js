import { encodeWav, synthesizeProviderSpeech } from '../server/src/speechProviders.js'

export const maxDuration = 60

function requestBody(body) {
  if (typeof body === 'string') return JSON.parse(body || '{}')
  return body || {}
}

export function createSpeechHandler({ synthesize = synthesizeProviderSpeech } = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return res.status(405).json({ error: 'Method not allowed' })
    }
    try {
      const body = requestBody(req.body)
      const speech = await synthesize(body.text, { voice: body.voice })
      const wav = encodeWav(speech.pcm, speech.sampleRate)
      res.setHeader('content-type', 'audio/wav')
      res.setHeader('content-length', String(wav.byteLength))
      res.setHeader('cache-control', 'no-store')
      return res.status(200).send(wav)
    } catch (error) {
      if (error instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON payload' })
      const message = error instanceof Error ? error.message : ''
      if (/Unknown narration voice|Narration text/.test(message)) {
        return res.status(400).json({ error: message.slice(0, 300) })
      }
      if (/not configured/.test(message)) return res.status(503).json({ error: message.slice(0, 300) })
      return res.status(502).json({ error: 'Speech synthesis failed; try another voice or the on-device fallback' })
    }
  }
}

export default createSpeechHandler()
