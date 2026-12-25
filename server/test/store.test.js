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
