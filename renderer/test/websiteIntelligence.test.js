import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWebsiteIntelligence } from '../src/websiteIntelligence.js'
import { buildPlanFromWebsiteExploration } from '../src/plan.js'

const exploration = {
  sourceUrl: 'https://example.com',
  coverage: 'completed',
  errors: [],
  pages: [
    {
      url: 'https://example.com', title: 'Example Product',
      description: 'A platform for teams to organize their work.',
      headings: ['Project workspace', 'Team collaboration'],
      text: 'Create projects and organize tasks with your team. Track progress across active workspaces.',
      links: [{ text: 'Pricing', href: 'https://example.com/pricing' }],
      images: [{ src: 'https://example.com/hero.png', alt: 'Product workspace' }],
    },
    {
      url: 'https://example.com/pricing', title: 'Pricing',
      description: 'Plans for different team sizes.',
      headings: ['Simple plans'],
      text: 'Choose a plan that fits your team. Compare available features before selecting a subscription.',
      links: [{ text: 'Home', href: 'https://example.com' }],
      images: [],
    },
  ],
}

test('website intelligence keeps facts linked to their observed source', () => {
  const result = buildWebsiteIntelligence(exploration)
  assert.equal(result.title, 'Example Product')
  assert.equal(result.pageCount, 2)
  assert.ok(result.facts.some((fact) => fact.sourceUrl === 'https://example.com/pricing'))
  assert.equal(result.discoveredJourneys[0].to, 'https://example.com/pricing')
  assert.equal(result.audience.value, null)
  assert.equal(result.audience.status, 'not-established')
  assert.ok(result.videoAnalysis.keyPoints.length > 0)
})

test('storyboard generation reuses the existing plan and includes evidence', () => {
  const result = buildPlanFromWebsiteExploration(
    { title: 'Example Product', hostname: 'example.com', url: 'https://example.com' },
    { template: 'cinematic', aspect: '16:9', durationSec: 18 },
    exploration,
  )
  assert.ok(result.scenes.length >= 3)
  assert.equal(result.intelligence.pageCount, 2)
  assert.ok(result.scenes.some((scene) => scene.title === 'Project workspace'))
})
