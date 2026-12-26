import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { VercelJobStore } from '../../renderer/src/store.js'
import { createVercelExplorerJob } from '../src/explorerJobs.js'
import { getVercelJob } from '../src/vercelJobs.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-explorer-jobs-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return new VercelJobStore({ localDir: directory })
}

test('explorer creation derives the origin and publishes only its job ID', async (t) => {
  const store = await fixture(t)
  const messages = []
  let receivedToken
  const created = await createVercelExplorerJob({ url: 'https://example.com', maxPages: 2 }, {
    store,
    allowedOrigins: 'https://example.com',
    oidcToken: 'request-oidc-explorer',
    queueFactory: ({ oidcToken }) => {
      receivedToken = oidcToken
      return { send: async (topic, payload, options) => { messages.push({ topic, payload, options }); return { messageId: 'message-explorer' } } }
    },
  })
  assert.equal(created.kind, 'explore')
  assert.equal(created.status, 'queued')
  assert.equal(created.authorizedOrigins, undefined)
  assert.equal(receivedToken, 'request-oidc-explorer')
  assert.equal(messages[0].payload.jobId, created.id)
  assert.equal(messages[0].options.idempotencyKey, created.id)
  assert.deepEqual((await store.get(created.id)).authorizedOrigins, ['https://example.com'])
})

test('a completed default read-only job returns its sanitized report to the Studio', async (t) => {
  const store = await fixture(t)
  const created = await createVercelExplorerJob({ url: 'https://example.com' }, {
    store,
    allowedOrigins: 'https://example.com',
    queue: { send: async () => ({ messageId: 'message-explorer' }) },
  })
  await store.update(created.id, {
    status: 'completed',
    report: { mode: 'read-only', sourceUrl: 'https://example.com/', pages: [], formSubmissions: 0, intelligence: {}, plan: { scenes: [] }, warnings: [] },
  })
  const result = await getVercelJob(created.id, store)
  assert.equal(result.input.mode, 'read-only')
  assert.equal(result.report.mode, 'read-only')
  assert.equal(result.report.formSubmissions, 0)
})

test('read-only explorer creation accepts any public origin without trusting caller origins', async (t) => {
  const store = await fixture(t)
  let sent = false
  const created = await createVercelExplorerJob({
    url: 'https://other.example/path', authorizedOrigins: ['https://evil.example'],
  }, {
    store,
    allowedOrigins: 'https://example.com',
    queue: { send: async () => { sent = true; return { messageId: 'message-explorer' } } },
  })
  assert.equal(sent, true)
  assert.deepEqual((await store.get(created.id)).authorizedOrigins, ['https://other.example'])
})

test('explorer queue failure is recorded as a failed job', async (t) => {
  const store = await fixture(t)
  await assert.rejects(createVercelExplorerJob({ url: 'https://example.com' }, {
    store,
    allowedOrigins: 'https://example.com',
    queue: { send: async () => { throw new Error('queue unavailable') } },
  }), /queue unavailable/)
  const files = await fs.readdir(store.localDir)
  const stored = JSON.parse(await fs.readFile(path.join(store.localDir, files[0]), 'utf8'))
  assert.equal(stored.status, 'failed')
  assert.match(stored.error, /queue could not be reached/)
})
