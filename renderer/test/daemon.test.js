import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { processRenderMessage } from '../daemon.js'
import { VercelJobStore } from '../src/store.js'

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-daemon-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const store = new VercelJobStore({ localDir: directory })
  const job = { id: 'daemon-test', kind: 'render', status: 'queued', stage: 'queued', url: 'https://example.com' }
  await store.put(job)
  return { store, job }
}

test('daemon acknowledges a successful render and does not process canceled jobs', async (t) => {
  const { store, job } = await setup(t)
  let calls = 0
  const renderer = async (current, { store: activeStore }) => {
    calls += 1
    await activeStore.update(current.id, { status: 'completed', stage: 'completed', progress: 100 })
  }
  const result = await processRenderMessage({ jobId: job.id }, { deliveryCount: 1 }, { store, renderer })
  assert.equal(result.status, 'completed')
  assert.equal(calls, 1)
  await store.update(job.id, { status: 'canceled' })
  // A completed job is also idempotent; use a fresh canceled job for the skip check.
  const canceled = { ...job, id: 'daemon-canceled', status: 'canceled' }
  await store.put(canceled)
  await processRenderMessage({ jobId: canceled.id }, {}, { store, renderer })
  assert.equal(calls, 1)
})

test('daemon leaves transient failures retryable and fails after three deliveries', async (t) => {
  const { store, job } = await setup(t)
  const renderer = async () => { throw new Error('encoder unavailable') }
  await assert.rejects(processRenderMessage({ jobId: job.id }, { deliveryCount: 1 }, { store, renderer }), /encoder unavailable/)
  assert.equal((await store.get(job.id)).stage, 'retrying')
  const failed = await processRenderMessage({ jobId: job.id }, { deliveryCount: 3 }, { store, renderer })
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /encoder unavailable/)
})

test('daemon dispatches explorer jobs without invoking the video renderer', async (t) => {
  const { store } = await setup(t)
  const job = {
    id: 'explorer-daemon-test', kind: 'explore', status: 'queued', stage: 'queued',
    url: 'https://example.com', input: { maxPages: 1 }, authorizedOrigins: ['https://example.com'],
  }
  await store.put(job)
  let renderCalls = 0
  let explorerCalls = 0
  const result = await processRenderMessage({ jobId: job.id }, {}, {
    store,
    renderer: async () => { renderCalls += 1 },
    explorer: async () => { explorerCalls += 1; return { pages: [], formSubmissions: 0 } },
  })
  assert.equal(result.status, 'completed')
  assert.equal(result.report.formSubmissions, 0)
  assert.equal(renderCalls, 0)
  assert.equal(explorerCalls, 1)
})
