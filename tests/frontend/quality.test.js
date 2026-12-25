import test from 'node:test'
import assert from 'node:assert/strict'
import { createCreativeVariations, inspectStoryboard } from '../../src/lib/quality.ts'

const scenes = () => [
  { id: 'hook', type: 'hook', title: 'Example', body: 'Discover Example.', narration: 'Discover Example.', duration: 6, image: 'https://example.com/hero.jpg' },
  { id: 'point', type: 'text', title: 'A useful feature', body: 'A useful feature.', narration: 'A useful feature.', duration: 6 },
  { id: 'outro', type: 'outro', title: 'example.com', body: 'https://example.com/', narration: 'Explore Example.', duration: 6 },
]

test('valid storyboards receive heuristic review without a quality guarantee', () => {
  const report = inspectStoryboard(scenes(), { expectedDuration: 18, aspect: '16:9' })
  assert.equal(report.blocking, false)
  assert.equal(report.criticalCount, 0)
  assert.equal(report.reviewRequired, true)
  assert.match(report.scope, /not visual or audio\/video inspection/)
  assert.deepEqual(report.issues, [])
})

test('structural timeline and duration errors block rendering with specific evidence', () => {
  const input = scenes()
  input[1].duration = 0
  const report = inspectStoryboard(input, { expectedDuration: 18 })
  assert.equal(report.blocking, true)
  assert.ok(report.issues.some((issue) => issue.code === 'timeline-mismatch' && issue.evidence.includes('12s')))
  assert.ok(report.issues.some((issue) => issue.code === 'invalid-scene-duration' && issue.sceneId === 'point'))
})

test('review warnings identify missing visuals, pacing, duplication, and aspect mismatches', () => {
  const input = scenes()
  input[1] = { ...input[1], type: 'image', image: null, duration: 1, narration: 'one two three four five six seven eight nine ten' }
  input[2].narration = input[1].narration
  input[2].width = 1280
  input[2].height = 720
  const report = inspectStoryboard(input, { expectedDuration: 13, aspect: '4:5' })
  const codes = new Set(report.issues.map((issue) => issue.code))
  assert.ok(codes.has('short-scene'))
  assert.ok(codes.has('missing-visual'))
  assert.ok(codes.has('narration-pacing'))
  assert.ok(codes.has('duplicate-scene-content'))
  assert.ok(codes.has('aspect-mismatch'))
  assert.ok(report.issues.every((issue) => issue.evidence.length > 0 && issue.recommendation.length > 0))
  assert.equal(report.blocking, false)
})

test('creative variations preserve content and exact total duration', () => {
  const input = scenes()
  const original = JSON.stringify(input)
  const variations = createCreativeVariations(input, 'cinematic')
  assert.ok(variations.length >= 2)
  assert.ok(variations.some((variation) => variation.kind === 'pacing'))
  assert.ok(variations.some((variation) => variation.kind === 'style'))
  const pacing = variations.find((variation) => variation.kind === 'pacing')
  assert.ok(pacing.scenes[0].duration > input[0].duration)
  for (const variation of variations) {
    assert.equal(variation.scenes.reduce((sum, scene) => sum + scene.duration, 0), 18)
    assert.deepEqual(variation.scenes.map((scene) => scene.narration), input.map((scene) => scene.narration))
    assert.deepEqual(variation.scenes.map((scene) => scene.body), input.map((scene) => scene.body))
  }
  assert.equal(JSON.stringify(input), original)
})

test('variations are not generated for malformed or over-limit storyboards', () => {
  assert.deepEqual(createCreativeVariations([], 'cinematic'), [])
  const invalid = scenes()
  invalid[0].duration = Number.NaN
  assert.deepEqual(createCreativeVariations(invalid, 'cinematic'), [])
  const many = Array.from({ length: 13 }, (_, index) => ({ ...scenes()[0], id: `scene-${index}`, duration: 1 }))
  assert.deepEqual(createCreativeVariations(many, 'cinematic'), [])
})
