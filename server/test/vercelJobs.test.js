import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { VercelJobStore } from '../../renderer/src/store.js'
import { cancelVercelJob, createRenderQueue, createVercelRenderJob, getVercelJob } from '../src/vercelJobs.js'

const analysis = {
  sourceUrl: 'https://example.com/', title: 'Example', description: 'A public page',
  headings: [], keyPoints: ['A useful point'], images: [], pagesRead: 1,
  coverage: 'public-page', warnings: [], profile: null, sources: [],
}

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-vercel-jobs-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return new VercelJobStore({ localDir: directory })
}

test('queue client uses request OIDC authentication and unpinned regional scope', (t) => {
  const previousRegion = process.env.QUEUE_REGION
  process.env.QUEUE_REGION = 'iad1'
  t.after(() => {
    if (previousRegion === undefined) delete process.env.QUEUE_REGION
    else process.env.QUEUE_REGION = previousRegion
  })
  let options
  class FakeQueueClient {
    constructor(value) { options = value }
  }
  createRenderQueue({ oidcToken: 'request-oidc-test', QueueClientClass: FakeQueueClient })
  assert.deepEqual(options, {
    region: 'iad1', deploymentId: null, token: 'request-oidc-test',
  })
})

test('render creation passes the request token to the default queue factory', async (t) => {
  const store = await fixture(t)
  let receivedToken
  await createVercelRenderJob({ url: 'https://example.com', analysis }, {
    store,
    oidcToken: 'request-oidc-test',
    queueFactory: ({ oidcToken }) => {
      receivedToken = oidcToken
      return { send: async () => ({ messageId: 'message-request-oidc' }) }
    },
  })
  assert.equal(receivedToken, 'request-oidc-test')
})

test('Vercel render creation publishes an ID and supports status and cancellation', async (t) => {
  const store = await fixture(t)
  const messages = []
  const queue = { send: async (topic, payload, options) => { messages.push({ topic, payload, options }); return { messageId: 'message-1' } } }
  const created = await createVercelRenderJob({ url: 'https://example.com', analysis, voice: 'zoey', script: 'Hello server.' }, { store, queue })
  assert.equal(created.status, 'queued')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].payload.jobId, created.id)
  assert.equal(messages[0].options.idempotencyKey, created.id)
  assert.equal((await getVercelJob(created.id, store)).voice, 'zoey')
  assert.equal((await cancelVercelJob(created.id, store)).status, 'canceled')
  await store.update(created.id, { status: 'completed', outputUrl: '/should-not-resurrect' })
  assert.equal((await getVercelJob(created.id, store)).status, 'canceled')
})

test('ordinary pages can be analyzed by the Vercel API before enqueueing', async (t) => {
  const store = await fixture(t)
  let analyzed = false
  const created = await createVercelRenderJob({ url: 'https://example.com' }, {
    store,
    queue: { send: async () => ({ messageId: 'message-2' }) },
    analyze: async () => { analyzed = true; return { done: true, state: { analysis } } },
  })
  assert.equal(analyzed, true)
  assert.equal(created.analysis.title, 'Example')
  assert.equal(created.options.aiClips, false)
})

test('the producer honors a custom queue topic', async (t) => {
  const previous = process.env.RENDER_QUEUE_TOPIC
  process.env.RENDER_QUEUE_TOPIC = 'custom-render-topic'
  t.after(() => {
    if (previous === undefined) delete process.env.RENDER_QUEUE_TOPIC
    else process.env.RENDER_QUEUE_TOPIC = previous
  })
  const { RENDER_QUEUE_TOPIC } = await import(`../src/vercelJobs.js?topic=${Date.now()}`)
  assert.equal(RENDER_QUEUE_TOPIC, 'custom-render-topic')
})

test('queue failure is recorded instead of leaving a permanently queued job', async (t) => {
  const store = await fixture(t)
  await assert.rejects(createVercelRenderJob({ url: 'https://example.com', analysis }, {
    store, queue: { send: async () => { throw new Error('queue unavailable') } },
  }), /queue unavailable/)
  const directory = path.dirname(store.localPath('x'))
  const [file] = await fs.readdir(directory)
  const stored = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'))
  assert.equal(stored.status, 'failed')
})
