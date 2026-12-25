import test from 'node:test'
import assert from 'node:assert/strict'
import { createExplorerScreenshotHandler } from '../../api/jobs/[id]/explorer/[page].js'

function response() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    ended: false,
    headersSent: false,
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.statusCode = code; return this },
    json(value) { this.body = value; this.headersSent = true; return this },
    end() { this.ended = true; this.headersSent = true; return this },
  }
}

function request(overrides = {}) {
  return {
    method: 'GET',
    url: '/api/jobs/explorer-route-test/explorer/page-1',
    query: { id: 'explorer-route-test', page: 'page-1' },
    headers: {},
    ...overrides,
  }
}

test('explorer screenshot route returns only a private job-scoped signed URL', async () => {
  let signedFor
  const store = {
    localDir: null,
    get: async () => ({
      kind: 'explore', status: 'completed', input: { mode: 'read-only' },
      report: { pages: [{ id: 'page-1', screenshot: { url: '/api/jobs/explorer-route-test/explorer/page-1' } }] },
    }),
    signedExplorerUrl: async (id, pageId) => {
      signedFor = { id, pageId }
      return 'https://signed.invalid/explorer/explorer-route-test/page-1.png?signature=private'
    },
  }
  const handler = createExplorerScreenshotHandler({ storeForRequest: () => store })
  const res = response()
  await handler(request(), res)
  assert.equal(res.statusCode, 302)
  assert.deepEqual(signedFor, { id: 'explorer-route-test', pageId: 'page-1' })
  assert.equal(res.headers.Location, 'https://signed.invalid/explorer/explorer-route-test/page-1.png?signature=private')
  assert.equal(res.headers['Cache-Control'], 'private, no-store')
  assert.equal(res.ended, true)
  assert.equal(JSON.stringify(res.body).includes('signature'), false)
})

test('explorer screenshot route never serves private authenticated screens', async () => {
  const store = {
    localDir: null,
    get: async () => ({
      kind: 'explore', status: 'completed',
      report: { pages: [{ id: 'page-1', private: true, screenshot: { url: '/api/jobs/explorer-route-test/explorer/page-1' } }] },
    }),
    signedExplorerUrl: async () => { throw new Error('must not sign a private screen') },
  }
  const handler = createExplorerScreenshotHandler({ storeForRequest: () => store })
  const res = response()
  await handler(request(), res)
  assert.equal(res.statusCode, 404)
})

test('explorer screenshot route does not serve authenticated journey captures without authentication', async () => {
  const store = {
    localDir: null,
    get: async () => ({
      kind: 'explore', status: 'completed', input: { mode: 'quickcart-seller' },
      report: { pages: [{ id: 'page-1', screenshot: { url: '/api/jobs/explorer-route-test/explorer/page-1' } }] },
    }),
    signedExplorerUrl: async () => { throw new Error('must not sign an authenticated screen') },
  }
  const handler = createExplorerScreenshotHandler({ storeForRequest: () => store })
  const res = response()
  await handler(request(), res)
  assert.equal(res.statusCode, 404)
})

test('explorer screenshot route does not expose unfinished or unrelated jobs', async () => {
  const store = {
    localDir: null,
    get: async () => ({ kind: 'render', status: 'completed', report: { pages: [] } }),
    signedExplorerUrl: async () => { throw new Error('must not sign') },
  }
  const handler = createExplorerScreenshotHandler({ storeForRequest: () => store })
  const res = response()
  await handler(request(), res)
  assert.equal(res.statusCode, 404)
  assert.equal(res.body.error, 'Explorer screenshot is not ready')

  const methodResponse = response()
  await handler(request({ method: 'POST' }), methodResponse)
  assert.equal(methodResponse.statusCode, 405)
  assert.equal(methodResponse.headers.Allow, 'GET')
})
