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

test('4:5 plans use a 1080 by 1350 canvas', () => {
  const plan = buildPlan(
    { title: 'Example', hostname: 'example.com', url: 'https://example.com' },
    { template: 'cinematic', aspect: '4:5', durationSec: 6 },
  )
  assert.ok(plan.scenes.every((scene) => scene.width === 1080 && scene.height === 1350))
})

test('uses extracted key points when worker analysis is available', () => {
  const plan = buildPlan(
    { title: 'Example', description: 'Description', hostname: 'example.com', url: 'https://example.com', image: null },
    { template: 'cinematic', aspect: '16:9', durationSec: 18 },
    { keyPoints: ['First extracted point.', 'Second extracted point.'], images: [] },
  )
  assert.equal(plan.version, 2)
  assert.equal(plan.scenes.reduce((sum, scene) => sum + scene.duration, 0), 18)
  assert.ok(plan.scenes.some((scene) => scene.narration === 'First extracted point.'))
  assert.ok(plan.scenes.every((scene) => scene.duration > 0))
})

test('retains the screenshot fallback when no thumbnail or analysis image exists', () => {
  const plan = buildPlan(
    { title: 'Example', hostname: 'example.com', url: 'https://example.com', image: null, screenshot: 'https://example.com/screen.jpg' },
    { template: 'cinematic', aspect: '16:9', durationSec: 18 },
  )
  assert.equal(plan.scenes[0].image, 'https://example.com/screen.jpg')
})
