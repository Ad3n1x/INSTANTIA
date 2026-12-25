import test from 'node:test'
import assert from 'node:assert/strict'
import { listVoiceCatalog, parseVoiceId } from '../src/voiceCatalog.js'
import { parseCpuRenderInput } from '../src/cpuValidation.js'

test('voice IDs preserve Phonon compatibility and validate remote providers', () => {
  assert.deepEqual(parseVoiceId('maeve'), { id: 'maeve', provider: 'phonon', voice: 'maeve' })
  assert.deepEqual(parseVoiceId('phonon:maeve'), { id: 'maeve', provider: 'phonon', voice: 'maeve' })
  assert.deepEqual(parseVoiceId('kokoro:af_heart'), { id: 'kokoro:af_heart', provider: 'kokoro', voice: 'af_heart' })
  assert.deepEqual(parseVoiceId('elevenlabs:voice_123'), { id: 'elevenlabs:voice_123', provider: 'elevenlabs', voice: 'voice_123' })
  assert.equal(parseVoiceId('kokoro:not-a-voice'), null)
  assert.equal(parseVoiceId('elevenlabs:../secret'), null)
  assert.equal(parseVoiceId('unknown'), null)
})

test('CPU render validation accepts the new voice IDs', () => {
  assert.equal(parseCpuRenderInput({ url: 'https://example.com', voice: 'kokoro:af_heart' }).voice, 'kokoro:af_heart')
  assert.equal(parseCpuRenderInput({ url: 'https://example.com', voice: 'elevenlabs:voice_123' }).voice, 'elevenlabs:voice_123')
  assert.throws(() => parseCpuRenderInput({ url: 'https://example.com', voice: 'kokoro:unknown' }), /Unknown narration voice/)
})

test('catalog includes local voices without requiring a cloud key', async () => {
  let called = false
  const catalog = await listVoiceCatalog({
    env: {},
    fetchImpl: async () => { called = true; throw new Error('should not fetch') },
  })
  assert.equal(catalog.elevenLabsConfigured, false)
  assert.equal(catalog.voices.length, 13)
  assert.equal(called, false)
})

test('catalog maps ElevenLabs voices without exposing the API key', async () => {
  let request
  const catalog = await listVoiceCatalog({
    env: { ELEVENLABS_API_KEY: 'test-secret' },
    fetchImpl: async (url, init) => {
      request = { url, init }
      return {
        ok: true,
        json: async () => ({ voices: [
          { voice_id: 'voice_123', name: 'George', labels: { accent: 'British', gender: 'Male' } },
          { voice_id: '../invalid', name: 'Invalid' },
        ] }),
      }
    },
  })
  assert.equal(request.url, 'https://api.elevenlabs.io/v1/voices')
  assert.equal(request.init.headers['xi-api-key'], 'test-secret')
  const remote = catalog.voices.find((voice) => voice.provider === 'elevenlabs')
  assert.equal(remote.id, 'elevenlabs:voice_123')
  assert.match(remote.description, /British/)
  assert.equal(catalog.voices.some((voice) => voice.name === 'Invalid'), false)
  assert.equal(JSON.stringify(catalog).includes('test-secret'), false)
})

test('catalog accepts the existing ELEVEN_LABS_API_KEY Vercel variable', async () => {
  let request
  const catalog = await listVoiceCatalog({
    env: { ELEVEN_LABS_API_KEY: 'alternate-secret' },
    fetchImpl: async (url, init) => {
      request = { url, init }
      return { ok: true, json: async () => ({ voices: [] }) }
    },
  })
  assert.equal(catalog.elevenLabsConfigured, true)
  assert.equal(request.init.headers['xi-api-key'], 'alternate-secret')
  assert.equal(JSON.stringify(catalog).includes('alternate-secret'), false)
})

test('catalog keeps local voices when ElevenLabs is unavailable', async () => {
  const catalog = await listVoiceCatalog({
    env: { ELEVENLABS_API_KEY: 'test-secret' },
    fetchImpl: async () => { throw new Error('offline') },
  })
  assert.equal(catalog.voices.length, 13)
  assert.match(catalog.elevenLabsError, /temporarily unavailable/)
  assert.equal(JSON.stringify(catalog).includes('test-secret'), false)
})
