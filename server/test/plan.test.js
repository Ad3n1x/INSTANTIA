import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan } from '../src/plan.js'

test('builds a complete storyboard with exact duration', () => {
  const plan = buildPlan(
    { title: 'Example', description: 'A useful description', hostname: 'example.com', url: 'https://example.com', image: null },
    { template: 'cinematic', aspect: '16:9', durationSec: 18 },
  )
  assert.equal(plan.scenes.length, 4)
  assert.equal(plan.scenes.reduce((sum, scene) => sum + scene.duration, 0), 18)
  assert.ok(plan.scenes.every((scene) => scene.prompt && scene.narration))
})
