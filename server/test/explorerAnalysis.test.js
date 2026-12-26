import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { VercelJobStore } from '../../renderer/src/store.js'
import { readAnalysisReceipt } from '../src/analysisReceipts.js'
import { readExplorerAnalysis } from '../src/explorerAnalysis.js'
import { createVercelRenderJob } from '../src/vercelJobs.js'

const report = {
  mode: 'read-only',
  sourceUrl: 'https://example.com/',
  pages: [{
    id: 'page-1', url: 'https://example.com/', title: 'Example',
    description: 'A public page', headings: ['A useful heading'], screenshot: null,
  }],
  intelligence: {
    sourceUrl: 'https://example.com/', title: 'Example', description: 'A public page',
    observedFacts: [{ text: 'Heading: A useful heading', sourceUrl: 'https://example.com/' }],
    images: ['https://example.com/image.jpg'], assumptions: [],
  },
  plan: { scenes: [] }, formSubmissions: 0, warnings: [],
}

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-explorer-analysis-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return new VercelJobStore({ localDir: directory })
}

function explorerJob(overrides = {}) {
  return {
    id: 'explorer-analysis', kind: 'explore', status: 'completed',
    url: 'https://example.com/', input: { mode: 'read-only' }, report,
    ...overrides,
  }
}

test('a completed read-only explorer job supplies trusted analysis to rendering', async (t) => {
  const store = await fixture(t)
  const job = explorerJob()
  await store.put(job)
  const reference = await readExplorerAnalysis(store, job.id, job.url)
  assert.equal(reference.state.analysis.coverage, 'read-only-website-exploration')
  assert.equal(reference.state.analysis.pagesRead, 1)
  assert.deepEqual(reference.state.analysis.keyPoints, ['Heading: A useful heading'])

  const created = await createVercelRenderJob({
    url: job.url, explorerJobId: job.id,
  }, { store, queue: { send: async () => ({ messageId: 'message-explorer-analysis' }) } })
  assert.equal(created.analysisJobId, null)
  assert.equal(created.explorerJobId, job.id)
  assert.equal(created.analysis.title, 'Example')
  assert.equal(created.analysis.coverage, 'read-only-website-exploration')
  assert.equal(created.analysis.text, undefined)
})

test('explorer query strings do not change the server-observed render source', async (t) => {
  const store = await fixture(t)
  const url = 'https://example.com/path?utm_source=test'
  const job = explorerJob({
    url,
    report: { ...report, sourceUrl: 'https://example.com/path', intelligence: { ...report.intelligence, sourceUrl: 'https://example.com/path' } },
  })
  await store.put(job)
  const reference = await readExplorerAnalysis(store, job.id, url)
  assert.equal(reference.state.analysis.sourceUrl, url)
})

test('profile roots cannot bypass complete-profile analysis with an explorer receipt', async (t) => {
  const store = await fixture(t)
  const url = 'https://instagram.com/example/'
  const job = explorerJob({
    url,
    report: { ...report, sourceUrl: url, intelligence: { ...report.intelligence, sourceUrl: url } },
  })
  await store.put(job)
  await assert.rejects(
    readExplorerAnalysis(store, job.id, url),
    /Website exploration is not complete, read-only, or available/,
  )
})

test('an explorer ID is not accepted as an analysis receipt', async (t) => {
  const store = await fixture(t)
  const job = explorerJob()
  await store.put(job)
  await assert.rejects(
    readAnalysisReceipt(store, job.id, job.url, { mode: 'render' }),
    /Analysis receipt is not available/,
  )
  await assert.rejects(
    createVercelRenderJob({ url: job.url, analysisJobId: job.id }, { store }),
    /Analysis receipt is not available/,
  )
})

test('incomplete, authenticated, and mismatched explorer jobs cannot become analysis receipts', async (t) => {
  const store = await fixture(t)
  const jobs = [
    explorerJob({ id: 'explorer-processing', status: 'processing' }),
    explorerJob({ id: 'explorer-authenticated', input: { mode: 'quickcart-seller' } }),
    explorerJob({ id: 'explorer-other-url', url: 'https://other.example/' }),
  ]
  for (const job of jobs) await store.put(job)
  for (const job of jobs) {
    await assert.rejects(
      readExplorerAnalysis(store, job.id, 'https://example.com/'),
      /Website exploration is not complete, read-only, or available/,
    )
  }
})
