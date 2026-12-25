import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWebsiteIntelligence } from '../src/websiteIntelligence.js'
import { buildPlanFromWebsiteExploration } from '../src/plan.js'

const pages = [{
  id: 'page-1',
  url: 'https://example.com/',
  title: 'Example Studio',
  description: 'A public product demonstration.',
  headings: ['Build better videos'],
  controls: [{ tag: 'button', label: 'Generate video' }],
  links: ['https://example.com/features'],
  images: ['https://example.com/hero.png'],
  colors: ['#112233'],
}]

test('website intelligence keeps observations attached to evidence', () => {
  const result = buildWebsiteIntelligence(pages)
  assert.equal(result.title, 'Example Studio')
  assert.equal(result.audience, null)
  assert.deepEqual(result.sellingPoints, [])
  assert.ok(result.observedFacts.some((fact) => fact.text.includes('Build better videos') && fact.sourceUrl === 'https://example.com/'))
  assert.equal(result.featureCandidates[0].name, 'button: Generate video')
  assert.deepEqual(result.branding.colors, ['#112233'])
})

test('exploration evidence reuses the existing bounded storyboard generator', () => {
  const intelligence = buildWebsiteIntelligence(pages)
  const plan = buildPlanFromWebsiteExploration({ pages, intelligence }, { durationSec: 12 })
  assert.ok(plan.scenes.length >= 2)
  assert.equal(plan.scenes.reduce((total, scene) => total + scene.duration, 0), 12)
  assert.ok(plan.scenes.every((scene) => scene.width === 1280 && scene.height === 720))
  const portrait = buildPlanFromWebsiteExploration({ pages, intelligence }, { aspect: '4:5', durationSec: 12 })
  assert.ok(portrait.scenes.every((scene) => scene.width === 1080 && scene.height === 1350))
})
