import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { processRenderMessage } from '../daemon.js'
import { VercelJobStore } from '../src/store.js'

const TARGET = 'https://quick-cart-ad3n1x.vercel.app'
const API = 'https://quickcart-api-f7x7.onrender.com'

async function setup(t, overrides = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-auth-daemon-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const store = new VercelJobStore({ localDir: directory })
  const job = {
    id: 'authenticated-daemon-test', kind: 'explore', status: 'queued', stage: 'queued',
    url: `${TARGET}/`,
    input: {
      mode: 'quickcart-seller', apiOrigin: API, createStore: true, createProduct: true,
      createVideo: true, durationSec: 18,
    },
    authorizedOrigins: [TARGET, API],
    ...overrides,
  }
  await store.put(job)
  return { store, job }
}

const report = {
  mode: 'authenticated', sourceUrl: `${TARGET}/`, steps: ['signup_submitted'],
  formSubmissions: 1, ordersCreated: 0, paymentsCreated: 0,
  intelligence: { title: 'QuickCart test', description: 'Test journey', observedFacts: [], images: [] },
  plan: { scenes: [{ id: 'hook', title: 'QuickCart test', duration: 18 }], language: 'en', version: 1 },
  pages: [], warnings: [],
}

test('authenticated Daemon saves the report and renders without repeating the journey', async (t) => {
  const { store } = await setup(t)
  let explorerCalls = 0
  let journeyCalls = 0
  let renderCalls = 0
  const credentials = { email: 'daemon@example.test', password: 'Daemon-Test-Password!42', phone: '+2348012345678' }
  const otpProvider = async () => '123456'
  const result = await processRenderMessage({ jobId: 'authenticated-daemon-test' }, {}, {
    store, credentials, otpProvider,
    explorer: async () => { explorerCalls += 1; return { ...report, mode: 'read-only' } },
    journeyExplorer: async (_current, options) => {
      journeyCalls += 1
      assert.equal(options.credentials.email, credentials.email)
      assert.equal(options.otpProvider, otpProvider)
      return report
    },
    renderer: async (current, { store: activeStore }) => {
      renderCalls += 1
      assert.equal(current.kind, 'render')
      assert.equal(current.report.mode, 'authenticated')
      assert.equal(current.plan.scenes.length, 1)
      await activeStore.update(current.id, { status: 'completed', stage: 'completed', progress: 100 })
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(result.report.mode, 'authenticated')
  assert.equal(explorerCalls, 1)
  assert.equal(journeyCalls, 1)
  assert.equal(renderCalls, 1)
  const serialized = JSON.stringify(await store.get('authenticated-daemon-test'))
  assert.ok(!serialized.includes(credentials.email))
  assert.ok(!serialized.includes(credentials.password))
  // A queue redelivery is idempotent and cannot submit the seller forms again.
  await processRenderMessage({ jobId: 'authenticated-daemon-test' }, {}, {
    store,
    explorer: async () => { explorerCalls += 1 },
    journeyExplorer: async () => { journeyCalls += 1 },
    renderer: async () => { renderCalls += 1 },
  })
  assert.equal(explorerCalls, 1)
  assert.equal(journeyCalls, 1)
  assert.equal(renderCalls, 1)
})

test('authenticated report-only jobs complete without invoking the renderer', async (t) => {
  const { store } = await setup(t, {
    input: { mode: 'quickcart-seller', apiOrigin: API, createStore: true, createProduct: true, createVideo: false },
  })
  let renderCalls = 0
  const result = await processRenderMessage({ jobId: 'authenticated-daemon-test' }, {}, {
    store,
    explorer: async () => ({ ...report, mode: 'read-only' }),
    journeyExplorer: async () => report,
    renderer: async () => { renderCalls += 1 },
  })
  assert.equal(result.status, 'completed')
  assert.equal(result.kind, 'explore')
  assert.equal(result.report.mode, 'authenticated')
  assert.equal(renderCalls, 0)
})

test('a failed authenticated mutation is failed closed instead of blindly retried', async (t) => {
  const { store } = await setup(t)
  let journeyCalls = 0
  const options = {
    store,
    explorer: async () => ({ ...report, mode: 'read-only' }),
    journeyExplorer: async () => { journeyCalls += 1; throw new Error('sign-up failed after a possible mutation') },
    renderer: async () => { throw new Error('must not render') },
  }
  const result = await processRenderMessage({ jobId: 'authenticated-daemon-test' }, { deliveryCount: 1 }, options)
  assert.equal(result.status, 'failed')
  assert.equal(journeyCalls, 1)
  const redelivered = await processRenderMessage({ jobId: 'authenticated-daemon-test' }, { deliveryCount: 2 }, options)
  assert.equal(redelivered.status, 'failed')
  assert.equal(journeyCalls, 1)
})

test('public crawl failure does not block the authorized seller journey', async (t) => {
  const { store } = await setup(t)
  let journeyCalls = 0
  const result = await processRenderMessage({ jobId: 'authenticated-daemon-test' }, {}, {
    store,
    explorer: async () => { throw new Error('public crawl unavailable') },
    journeyExplorer: async (_current, options) => {
      journeyCalls += 1
      assert.equal(options.publicReport.pages.length, 0)
      assert.match(options.publicReport.warnings[0], /continuing/)
      return { ...report, warnings: options.publicReport.warnings }
    },
    renderer: async (current, { store: activeStore }) => {
      await activeStore.update(current.id, { status: 'completed', stage: 'completed', progress: 100 })
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(journeyCalls, 1)
  assert.match(result.report.warnings[0], /continuing/)
})

test('a transient render failure retries only rendering, not seller mutations', async (t) => {
  const { store } = await setup(t)
  let explorerCalls = 0
  let journeyCalls = 0
  let renderCalls = 0
  const options = {
    store,
    explorer: async () => { explorerCalls += 1; return { ...report, mode: 'read-only' } },
    journeyExplorer: async () => { journeyCalls += 1; return report },
    renderer: async (current, { store: activeStore }) => {
      renderCalls += 1
      if (renderCalls === 1) throw new Error('temporary encoder failure')
      await activeStore.update(current.id, { status: 'completed', stage: 'completed', progress: 100 })
    },
  }
  await assert.rejects(processRenderMessage({ jobId: 'authenticated-daemon-test' }, { deliveryCount: 1 }, options), /temporary encoder failure/)
  assert.equal((await store.get('authenticated-daemon-test')).kind, 'explore')
  assert.equal((await store.get('authenticated-daemon-test')).stage, 'retrying')
  const result = await processRenderMessage({ jobId: 'authenticated-daemon-test' }, { deliveryCount: 2 }, options)
  assert.equal(result.status, 'completed')
  assert.equal(explorerCalls, 1)
  assert.equal(journeyCalls, 1)
  assert.equal(renderCalls, 2)
})

test('a saved authenticated report resumes at rendering without another mutation', async (t) => {
  const { store } = await setup(t, { status: 'processing', stage: 'report_ready', report })
  let journeyCalls = 0
  let renderCalls = 0
  const result = await processRenderMessage({ jobId: 'authenticated-daemon-test' }, {}, {
    store,
    explorer: async () => { throw new Error('must not repeat public exploration') },
    journeyExplorer: async () => { journeyCalls += 1; throw new Error('must not repeat seller actions') },
    renderer: async (current, { store: activeStore }) => {
      renderCalls += 1
      await activeStore.update(current.id, { status: 'completed', stage: 'completed', progress: 100 })
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(journeyCalls, 0)
  assert.equal(renderCalls, 1)
})
