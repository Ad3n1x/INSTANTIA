import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app.js'
import { JobStore } from '../src/store.js'

test('authenticated workers must retain claim ownership and public jobs hide tokens', async (t) => {
  const store = new JobStore()
  await store.init()
  await store.create({ id: 'secure-job', kind: 'render', status: 'queued', url: 'https://example.com' })
  await store.enqueue({ id: 'secure-job' })
  const app = createApp({ store, workerToken: 'test-secret', requireWorkerAuth: true })
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await store.close()
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const unauthorized = await fetch(`${base}/api/worker/claim`, { method: 'POST' })
  assert.equal(unauthorized.status, 401)
  const claimedResponse = await fetch(`${base}/api/worker/claim`, {
    method: 'POST', headers: { 'x-worker-token': 'test-secret' },
  })
  assert.equal(claimedResponse.status, 200)
  const claimed = await claimedResponse.json()
  assert.ok(claimed.claimToken)

  const missingOwner = await fetch(`${base}/api/worker/jobs/secure-job`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-worker-token': 'test-secret' },
    body: JSON.stringify({ status: 'completed' }),
  })
  assert.equal(missingOwner.status, 409)
  const wrongOwner = await fetch(`${base}/api/worker/jobs/secure-job`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-worker-token': 'test-secret', 'x-worker-claim': 'wrong-token' },
    body: JSON.stringify({ status: 'completed' }),
  })
  assert.equal(wrongOwner.status, 409)
  const updated = await fetch(`${base}/api/worker/jobs/secure-job`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-worker-token': 'test-secret', 'x-worker-claim': claimed.claimToken },
    body: JSON.stringify({ status: 'completed', stage: 'completed', progress: 100 }),
  })
  assert.equal(updated.status, 200)
  const publicResponse = await fetch(`${base}/api/jobs/secure-job`)
  const publicJob = await publicResponse.json()
  assert.equal(publicJob.status, 'completed')
  assert.equal(publicJob.claimToken, undefined)
  assert.equal(publicJob.claimedAtMs, undefined)
})
