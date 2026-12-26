import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../src/app.js'
import { JobStore } from '../src/store.js'

const meta = {
  url: 'https://example.com', title: 'Example', description: 'Description',
  hostname: 'example.com', image: null, screenshot: null,
}

test('API supports the complete worker job lifecycle', async (t) => {
  const artifactDir = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-api-'))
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
  const metaResponse = await fetch(`${base}/api/meta?url=${encodeURIComponent('https://example.com')}`)
  assert.equal(metaResponse.status, 200)
  assert.equal((await metaResponse.json()).title, 'Example')
  const invalidMetaResponse = await fetch(`${base}/api/meta?url=`)
  assert.equal(invalidMetaResponse.status, 400)
  const explorerResponse = await fetch(`${base}/api/jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com', explorerJobId: 'explorer-1' }),
  })
  assert.equal(explorerResponse.status, 400)
  assert.match((await explorerResponse.json()).error, /Vercel CPU Daemon/)
  const explorerRouteResponse = await fetch(`${base}/api/explore`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com', mode: 'read-only' }),
  })
  assert.equal(explorerRouteResponse.status, 503)
  assert.equal((await explorerRouteResponse.json()).code, 'EXPLORER_NOT_CONFIGURED')

  const createdResponse = await fetch(`${base}/api/jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com', durationSec: 6 }),
  })
  assert.equal(createdResponse.status, 202)
  const created = await createdResponse.json()
  assert.equal(created.status, 'queued')

  const claimResponse = await fetch(`${base}/api/worker/claim`, { method: 'POST' })
  assert.equal(claimResponse.status, 200)
  const claimed = await claimResponse.json()
  assert.equal(claimed.id, created.id)
  assert.equal(claimed.status, 'processing')

  const outputPath = path.join(artifactDir, created.id, 'output.mp4')
  await fs.mkdir(path.dirname(outputPath), { recursive: true })
  await fs.writeFile(outputPath, 'fake mp4 bytes')
  const captionsPath = path.join(artifactDir, created.id, 'captions.srt')
  await fs.writeFile(captionsPath, '1\\n00:00:00,000 --> 00:00:06,000\\nHello\\n')
  const updateResponse = await fetch(`${base}/api/worker/jobs/${created.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-claim': claimed.claimToken },
    body: JSON.stringify({ status: 'completed', stage: 'completed', progress: 100, outputPath, captionsPath }),
  })
  assert.equal(updateResponse.status, 200)

  const downloadResponse = await fetch(`${base}/api/jobs/${created.id}/download`)
  assert.equal(downloadResponse.status, 200)
  assert.equal(await downloadResponse.text(), 'fake mp4 bytes')
  const captionsResponse = await fetch(`${base}/api/jobs/${created.id}/captions`)
  assert.equal(captionsResponse.status, 200)
  assert.match(await captionsResponse.text(), /Hello/)

  const secondResponse = await fetch(`${base}/api/jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com', durationSec: 6 }),
  })
  const second = await secondResponse.json()
  const cancelResponse = await fetch(`${base}/api/jobs/${second.id}/cancel`, { method: 'POST' })
  assert.equal(cancelResponse.status, 200)
  assert.equal((await cancelResponse.json()).status, 'canceled')
  const lateUpdateResponse = await fetch(`${base}/api/worker/jobs/${second.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'completed', outputPath }),
  })
  assert.equal((await lateUpdateResponse.json()).status, 'canceled')
})
