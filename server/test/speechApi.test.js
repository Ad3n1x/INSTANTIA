import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app.js'
import { JobStore } from '../src/store.js'
import { createSpeechHandler } from '../../api/speech.js'

test('speech API serves the catalog and mono WAV narration', async (t) => {
  const store = new JobStore()
  const app = createApp({
    store,
    voiceCatalog: async () => ({
      voices: [{ id: 'elevenlabs:voice_123', provider: 'elevenlabs', voice: 'voice_123', name: 'George', description: 'ElevenLabs' }],
      elevenLabsConfigured: true,
      elevenLabsError: null,
      elevenLabsTruncated: false,
    }),
    speechSynthesizer: async (text, { voice }) => {
      assert.equal(text, 'Hello API')
      assert.equal(voice, 'elevenlabs:voice_123')
      return { pcm: Float32Array.from([0, 0.5, -0.5]), sampleRate: 24_000 }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await store.close()
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const catalogResponse = await fetch(`${base}/api/voices`)
  assert.equal(catalogResponse.status, 200)
  assert.equal((await catalogResponse.json()).voices[0].id, 'elevenlabs:voice_123')
  const speechResponse = await fetch(`${base}/api/speech`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Hello API', voice: 'elevenlabs:voice_123' }),
  })
  assert.equal(speechResponse.status, 200)
  assert.match(speechResponse.headers.get('content-type'), /audio\/wav/)
  const wav = Buffer.from(await speechResponse.arrayBuffer())
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(24), 24_000)
})

test('Vercel speech handler returns WAV and accepts a JSON string body', async () => {
  const handler = createSpeechHandler({
    synthesize: async (text, { voice }) => {
      assert.equal(text, 'Hello Vercel')
      assert.equal(voice, 'kokoro:af_heart')
      return { pcm: Float32Array.from([0, 0.25]), sampleRate: 24_000 }
    },
  })
  const response = {
    headers: {}, statusCode: 0, body: null,
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.statusCode = code; return this },
    send(body) { this.body = body; return this },
    json(body) { this.body = body; return this },
  }
  await handler({ method: 'POST', body: JSON.stringify({ text: 'Hello Vercel', voice: 'kokoro:af_heart' }) }, response)
  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['content-type'], 'audio/wav')
  assert.equal(response.body.toString('ascii', 0, 4), 'RIFF')
})
