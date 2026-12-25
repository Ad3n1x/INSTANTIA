import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { VercelJobStore } from '../src/store.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-store-concurrency-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return new VercelJobStore({ localDir: directory })
}

test('local updates are serialized and a late progress patch preserves cancellation', async (t) => {
  const store = await fixture(t)
  await store.put({ id: 'race-job', status: 'processing', progress: 10 })
  const original = store.updateLocal.bind(store)
  let releaseFirst
  let releaseSecond
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })
  const secondGate = new Promise((resolve) => { releaseSecond = resolve })
  let calls = 0
  store.updateLocal = async (id, patch) => {
    calls += 1
    if (calls === 1) await firstGate
    if (calls === 2) await secondGate
    return original(id, patch)
  }
  const cancel = store.update('race-job', { status: 'canceled' })
  const progress = store.update('race-job', { progress: 90 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1, 'the second update must wait for the first')
  releaseFirst()
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(calls, 2)
  releaseSecond()
  const [canceled, finished] = await Promise.all([cancel, progress])
  assert.equal(canceled.status, 'canceled')
  assert.equal(finished.status, 'canceled')
  const stored = JSON.parse(await fs.readFile(store.localPath('race-job'), 'utf8'))
  assert.equal(stored.status, 'canceled')
  assert.equal(stored.progress, 10)
  assert.equal(store.updateQueues.size, 0)
})

test('Blob job updates use ETags and do not overwrite a conflicting cancellation', async () => {
  let current = { id: 'race-job', status: 'processing', progress: 10 }
  let etag = 'version-1'
  let reads = 0
  const writes = []
  const store = new VercelJobStore({ localDir: null, prefix: 'jobs', authOptions: { token: 'test-only' } })
  store.blob = {
    get: async () => {
      reads += 1
      return {
        statusCode: 200,
        etag,
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(current)))
            controller.close()
          },
        }),
      }
    },
    put: async (_name, body, options) => {
      writes.push(options)
      if (writes.length === 1) {
        assert.equal(options.ifMatch, 'version-1')
        current = { id: 'race-job', status: 'canceled', progress: 10 }
        etag = 'version-2'
        const error = new Error('Precondition Failed: ETag does not match')
        error.statusCode = 412
        throw error
      }
    },
  }
  // The first read observes the old ETag. Simulate a concurrent cancellation,
  // then require the update to reread and preserve that terminal state.
  const result = await store.update('race-job', { progress: 90 })
  assert.equal(result.status, 'canceled')
  assert.equal(reads, 2)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].allowOverwrite, true)
  assert.equal(typeof writes[0].ifMatch, 'string')
})

test('revisioned compare-and-swap rejects a stale pagination writer', async (t) => {
  const store = await fixture(t)
  await store.put({ id: 'receipt-job', status: 'processing', revision: 1 })
  const updated = await store.compareAndSwap('receipt-job', { progress: 40 }, 1)
  assert.equal(updated.revision, 2)
  await assert.rejects(store.compareAndSwap('receipt-job', { progress: 80 }, 1), (error) => error.status === 409)
  assert.equal((await store.get('receipt-job')).progress, 40)
})

test('late updates cannot resurrect a failed local job', async (t) => {
  const store = await fixture(t)
  await store.put({ id: 'failed-job', status: 'failed', stage: 'failed' })
  const updated = await store.update('failed-job', { status: 'processing', progress: 50 })
  assert.equal(updated.status, 'failed')
  assert.equal((await store.get('failed-job')).status, 'failed')
})

test('Blob updates fail closed when the storage response has no ETag', async () => {
  const store = new VercelJobStore({ localDir: null, prefix: 'jobs', authOptions: { token: 'test-only' } })
  store.blob = {
    get: async () => ({
      statusCode: 200,
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ id: 'race-job', status: 'processing' })))
          controller.close()
        },
      }),
    }),
  }
  await assert.rejects(store.update('race-job', { progress: 50 }), /require an ETag/)
})
