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
