import test from 'node:test'
import assert from 'node:assert/strict'
import { createAss, createCaptionCues, createSrt, defaultScript } from '../src/script.js'
import { encodeWav, mixAudio } from '../src/audio.js'
import { buildPlan } from '../src/plan.js'

test('server script, captions, and storyboard are bounded and deterministic', () => {
  const meta = { title: 'Example', hostname: 'example.com', description: 'A public description' }
  const script = defaultScript(meta, 6, { keyPoints: ['A useful public point.'] })
  assert.ok(script.length > 0)
  const cues = createCaptionCues(script, 6)
  assert.ok(cues.length > 0)
  assert.equal(cues.at(-1).end, 6)
  assert.match(createSrt(script, 6), /00:00:06,000/)
  assert.match(createAss(script, 6, 1280, 720), /Dialogue:/)
  const plan = buildPlan(meta, { template: 'cinematic', aspect: '16:9', durationSec: 6 }, null)
  assert.equal(plan.scenes.reduce((sum, scene) => sum + scene.duration, 0), 6)
  const portrait = buildPlan(meta, { template: 'cinematic', aspect: '4:5', durationSec: 6 }, null)
  assert.ok(portrait.scenes.every((scene) => scene.width === 1080 && scene.height === 1350))
})

test('server audio mixing produces a valid PCM WAV with non-silent music', () => {
  const pcm = mixAudio({ music: true, durationSec: 6 })
  assert.ok(pcm.some((sample) => sample !== 0))
  const wav = encodeWav(pcm)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.ok(wav.length > 1000)
})
