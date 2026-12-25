import test from 'node:test'
import assert from 'node:assert/strict'
import { JobStore } from '../src/store.js'

test('memory store supports job lifecycle and claiming', async () => {
  const store = new JobStore()
  const job = { id: 'job-1', status: 'queued', progress: 0 }
  await store.create(job)
  await store.enqueue(job)
  const claimed = await store.claim()
  assert.equal(claimed.id, job.id)
  assert.equal(claimed.status, 'processing')
  assert.equal(await store.claim(), null)
  await store.update(job.id, { status: 'completed', outputUrl: 'https://cdn.example/video.mp4' })
  assert.equal((await store.get(job.id)).outputUrl, 'https://cdn.example/video.mp4')
  await store.close()
})

test('late worker updates cannot overwrite cancellation', async () => {
  const store = new JobStore()
  await store.create({ id: 'job-2', status: 'processing', progress: 40 })
  const canceled = await store.update('job-2', { status: 'canceled', stage: 'canceled' })
  const lateUpdate = await store.update('job-2', { status: 'completed', progress: 100 })
  assert.equal(canceled.status, 'canceled')
  assert.equal(lateUpdate.status, 'canceled')
  assert.equal(lateUpdate.progress, 40)
  await store.close()
})

test('stale claims are recovered and old owners are fenced', async () => {
  let now = 1_000
  const store = new JobStore('', { processingTimeoutMs: 100, now: () => now })
  await store.init()
  await store.create({ id: 'job-stale', status: 'queued' })
  await store.enqueue({ id: 'job-stale' })
  const first = await store.claim()
  assert.equal(first.attempts, 1)
  now += 101
  const second = await store.claim()
  assert.equal(second.id, first.id)
  assert.equal(second.attempts, 2)
  const late = await store.update(first.id, { status: 'completed' }, { claimToken: first.claimToken })
  assert.equal(late.status, 'processing')
  const finished = await store.update(first.id, { status: 'completed' }, { claimToken: second.claimToken })
  assert.equal(finished.status, 'completed')
  await store.close()
})

test('failed deliveries are requeued only up to the attempt limit', async () => {
  const store = new JobStore('', { maxAttempts: 2 })
  await store.init()
  await store.create({ id: 'job-retry', status: 'queued' })
  await store.enqueue({ id: 'job-retry' })
  const first = await store.claim()
  assert.equal((await store.retry(first.id, 'encoder offline', { claimToken: first.claimToken })).status, 'queued')
  const second = await store.claim()
  assert.equal(second.attempts, 2)
  const failed = await store.retry(second.id, 'encoder offline', { claimToken: second.claimToken })
  assert.equal(failed.status, 'failed')
  assert.equal(await store.claim(), null)
  await store.close()
})
