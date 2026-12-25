import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { synthesizeSpeech } from '../src/speech.js'

const enabled = process.env.RUN_PHONON_TESTS === '1' && existsSync(new URL('../../public/phonon/model.q8.gguf', import.meta.url))

test('all five narration voices synthesize non-silent server PCM', { skip: enabled ? false : 'set RUN_PHONON_TESTS=1 with Phonon assets' }, async () => {
  for (const voice of ['reuben', 'easton', 'sterling', 'zoey', 'maeve']) {
    const result = await synthesizeSpeech(`Hello from ${voice}, the server narration voice.`, { voice })
    assert.equal(result.sampleRate, 24_000)
    assert.ok(result.pcm.length > 24_000)
    assert.ok(result.pcm.some((sample) => Math.abs(sample) > 0.001))
  }
})

test('renderer dispatches ElevenLabs voices through the remote provider', async () => {
  let request
  const bytes = Uint8Array.from([0, 0, 255, 127])
  const result = await synthesizeSpeech('Hello from the remote renderer.', {
    voice: 'elevenlabs:voice_123',
    env: { ELEVENLABS_API_KEY: 'test-secret' },
    fetchImpl: async (url, init) => {
      request = { url, init }
      return {
        ok: true,
        headers: new Headers({ 'content-length': String(bytes.byteLength) }),
        arrayBuffer: async () => bytes.buffer,
      }
    },
  })
  assert.equal(request.url.searchParams.get('output_format'), 'pcm_24000')
  assert.equal(result.sampleRate, 24_000)
  assert.equal(result.pcm.length, 2)
  assert.ok(result.pcm[1] > 0.99)
})
