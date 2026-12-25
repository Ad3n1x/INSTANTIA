import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../src/app.js'
import { JobStore } from '../src/store.js'

const meta = {
  url: 'https://example.com/', title: 'Example', description: 'Description',
  hostname: 'example.com', image: null, screenshot: null,
}

test('queued analysis is public-safe and can be reused by a render job', async (t) => {
  const artifactDir = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-analysis-'))
  const store = new JobStore()
  const app = createApp({ store, artifactDir, metadataFetcher: async () => meta })
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await store.close()
    await fs.rm(artifactDir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const analyzeResponse = await fetch(`${base}/api/analyze`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: meta.url, includeProfile: false }),
  })
  assert.equal(analyzeResponse.status, 202)
  const analysisJob = await analyzeResponse.json()
  assert.equal(analysisJob.kind, 'analysis')
  assert.equal(analysisJob.status, 'queued')

  const claimResponse = await fetch(`${base}/api/worker/claim`, { method: 'POST' })
  const claimed = await claimResponse.json()
  assert.equal(claimed.id, analysisJob.id)
  assert.equal(claimed.analysisOnly, true)

  const analysis = {
    sourceUrl: meta.url, title: 'Analyzed title', description: 'Analyzed description',
    keyPoints: ['A useful extracted point.'], headings: ['Overview'], images: [],
    pagesRead: 1, coverage: 'public-page', warnings: [], profile: null,
    text: 'raw document text should not be exposed',
  }
  const updateResponse = await fetch(`${base}/api/worker/jobs/${analysisJob.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-claim': claimed.claimToken },
    body: JSON.stringify({
      status: 'completed', stage: 'analysis_complete', progress: 100,
      analysis, meta: { ...meta, title: 'Analyzed title' }, plan: { scenes: [] },
    }),
  })
  assert.equal(updateResponse.status, 200)
  const updatedAnalysis = await updateResponse.json()
  assert.equal(updatedAnalysis.analysis.text, undefined)
  assert.equal(updatedAnalysis.analysis.keyPoints[0], 'A useful extracted point.')

  const renderResponse = await fetch(`${base}/api/jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: meta.url, durationSec: 18, analysisJobId: analysisJob.id }),
  })
  assert.equal(renderResponse.status, 202)
  const render = await renderResponse.json()
  assert.equal(render.analysisJobId, analysisJob.id)
  assert.equal(render.plan.version, 2)
  assert.equal(render.meta.title, 'Analyzed title')

  const renderClaimResponse = await fetch(`${base}/api/worker/claim`, { method: 'POST' })
  const renderClaim = await renderClaimResponse.json()
  assert.equal(renderClaim.id, render.id)
  assert.equal(renderClaim.analysis.keyPoints[0], 'A useful extracted point.')
})
