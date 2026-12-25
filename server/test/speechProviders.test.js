import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeWav, synthesizeProviderSpeech } from '../src/speechProviders.js'

function pcmResponse(bytes) {
  return {
    ok: true,
    headers: new Headers({ 'content-length': String(bytes.byteLength) }),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  }
}

test('ElevenLabs requests 24 kHz PCM and converts it to float samples', async () => {
  let request
  const result = await synthesizeProviderSpeech('Hello from ElevenLabs.', {
    voice: 'elevenlabs:voice_123',
    env: { ELEVENLABS_API_KEY: 'test-secret', ELEVENLABS_MODEL_ID: 'test-model' },
    fetchImpl: async (url, init) => {
      request = { url, init }
      return pcmResponse(Uint8Array.from([0, 0, 255, 127]))
    },
  })
  assert.equal(request.url.searchParams.get('output_format'), 'pcm_24000')
  assert.match(request.url.pathname, /\/voice_123$/)
  assert.equal(request.init.method, 'POST')
  assert.equal(request.init.headers['xi-api-key'], 'test-secret')
  assert.deepEqual(JSON.parse(request.init.body), { text: 'Hello from ElevenLabs.', model_id: 'test-model' })
  assert.equal(result.sampleRate, 24_000)
  assert.equal(result.pcm.length, 2)
  assert.equal(result.pcm[0], 0)
  assert.ok(result.pcm[1] > 0.99)
})

test('ElevenLabs accepts the existing ELEVEN_LABS_API_KEY Vercel variable', async () => {
  let request
  await synthesizeProviderSpeech('Hello with the existing variable.', {
    voice: 'elevenlabs:voice_123',
    env: { ELEVEN_LABS_API_KEY: 'alternate-secret' },
    fetchImpl: async (url, init) => {
      request = { url, init }
      return pcmResponse(Uint8Array.from([0, 0]))
    },
  })
  assert.equal(request.init.headers['xi-api-key'], 'alternate-secret')
})

test('Kokoro extracts RawAudio PCM and preserves the selected voice', async () => {
  let request
  const result = await synthesizeProviderSpeech('Hello from Kokoro.', {
    voice: 'kokoro:af_heart',
    tts: {
      generate: async (text, options) => {
        request = { text, options }
        return { audio: Float32Array.from([0, 0.5, -0.5]), sampling_rate: 24_000 }
      },
    },
  })
  assert.deepEqual(request, { text: 'Hello from Kokoro.', options: { voice: 'af_heart' } })
  assert.equal(result.sampleRate, 24_000)
  assert.deepEqual(Array.from(result.pcm), [0, 0.5, -0.5])
})

test('speech endpoint WAV encoding is valid mono 16-bit PCM', () => {
  const wav = encodeWav(Float32Array.from([0, 0.5, -0.5]), 24_000)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 24_000)
  assert.equal(wav.readUInt32LE(40), 6)
  assert.equal(wav.length, 50)
})

test('provider validation and missing credentials fail safely', async () => {
  await assert.rejects(synthesizeProviderSpeech('Hello', { voice: 'unknown' }), /Unknown narration voice/)
  await assert.rejects(synthesizeProviderSpeech('Hello', {
    voice: 'elevenlabs:voice_123', env: {},
  }), /API key is not configured/)
  await assert.rejects(synthesizeProviderSpeech('x'.repeat(12_001), { voice: 'kokoro:af_heart' }), /limited/)
})
