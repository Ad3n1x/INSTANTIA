import test from 'node:test'
import assert from 'node:assert/strict'
import { publicJob } from '../src/vercelJobs.js'

const readOnlyJob = () => ({
  id: 'explorer-public-test',
  kind: 'explore',
  status: 'completed',
  url: 'https://example.com/',
  input: { mode: 'read-only', maxPages: 2, maxDepth: 1, viewport: 'desktop', includeImages: true },
  authorizedOrigins: ['https://example.com'],
  report: {
    mode: 'read-only',
    sourceUrl: 'https://example.com/',
    formSubmissions: 0,
    pages: [{
      id: 'page-1', url: 'https://example.com/', requestedUrl: 'https://example.com/',
      title: 'Example', description: 'Public description', headings: ['Public heading'],
      text: 'raw-private-page-text', forms: [{ action: '/submit', fields: [{ name: 'password' }] }],
      controls: [{ label: 'Do not return controls' }], colors: ['not-a-color'],
      screenshot: { url: '/api/jobs/explorer-public-test/explorer/page-1', size: 1234 },
    }],
    failures: [],
    intelligence: {
      sourceUrl: 'https://example.com/', title: 'Example', description: 'Public description',
      observedFacts: [{ text: 'Heading: Public heading', sourceUrl: 'https://example.com/' }],
      featureCandidates: [], navigationPaths: [], branding: { colors: ['#A1B2C3'] },
      images: ['https://example.com/image.jpg'], audience: 'must-not-be-inferred',
      sellingPoints: ['must-not-be-inferred'], assumptions: ['Human review required.'],
    },
    plan: { scenes: [{ id: 'hook', type: 'hook', title: 'Example', body: 'Body', narration: 'Narration', duration: 6, image: 'https://example.com/image.jpg' }] },
    warnings: ['Forms were not submitted.'],
  },
})

test('public explorer responses allowlist evidence and omit raw/internal fields', () => {
  const result = publicJob(readOnlyJob())
  assert.equal(result.authorizedOrigins, undefined)
  assert.equal(result.report.formSubmissions, 0)
  assert.equal(result.report.pages[0].text, undefined)
  assert.equal(result.report.pages[0].forms, undefined)
  assert.equal(result.report.pages[0].controls, undefined)
  assert.equal(result.report.pages[0].screenshot.url, '/api/jobs/explorer-public-test/explorer/page-1')
  assert.equal(result.report.intelligence.audience, null)
  assert.deepEqual(result.report.intelligence.sellingPoints, [])
  assert.equal(result.report.plan.scenes[0].title, 'Example')
  assert.ok(!JSON.stringify(result).includes('raw-private-page-text'))
  assert.ok(!JSON.stringify(result).includes('password'))
  assert.ok(!JSON.stringify(result).includes('signed'))
})

test('authenticated explorer reports and input are never returned publicly', () => {
  const job = readOnlyJob()
  job.input = { mode: 'quickcart-seller', apiOrigin: 'https://api.example.com', createStore: true }
  job.report = { ...job.report, mode: 'authenticated', formSubmissions: 5, private: true }
  const result = publicJob(job)
  assert.equal(result.input, null)
  assert.equal(result.report, null)
  assert.ok(!JSON.stringify(result).includes('quickcart-seller'))
  assert.ok(!JSON.stringify(result).includes('api.example.com'))
})

test('explorer responses do not leak signed screenshot URLs', () => {
  const job = readOnlyJob()
  job.report.pages[0].screenshot.url = 'https://blob.invalid/private.png?signature=secret'
  const result = publicJob(job)
  assert.equal(result.report.pages[0].screenshot, null)
  assert.ok(!JSON.stringify(result).includes('signature'))
})
