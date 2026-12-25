import test from 'node:test'
import assert from 'node:assert/strict'
import { createExploreHandler } from '../../api/explore.js'

function response() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.statusCode = code; return this },
    json(value) { this.body = value; return this },
  }
}

test('explorer API forwards request OIDC without exposing it', async () => {
  let received
  const handler = createExploreHandler({
    createJob: async (body, options) => {
      received = { body, options }
      return { id: 'explorer-api-test', kind: 'explore', status: 'queued' }
    },
  })
  const res = response()
  await handler({ method: 'POST', body: { url: 'https://example.com' }, headers: { 'x-vercel-oidc-token': 'request-token' } }, res)
  assert.equal(res.statusCode, 202)
  assert.equal(received.options.oidcToken, 'request-token')
  assert.equal(res.body.id, 'explorer-api-test')
  assert.equal(JSON.stringify(res.body).includes('request-token'), false)
})

test('authenticated explorer API requires a server-side journey key', async () => {
  let calls = 0
  const handler = createExploreHandler({
    journeyKey: 'test-journey-key',
    createJob: async (body) => { calls += 1; return { id: 'authenticated-api-test', mode: body.mode } },
  })
  const body = { url: 'https://example.com', mode: 'quickcart-seller', apiOrigin: 'https://api.example.com' }
  const missing = response()
  await handler({ method: 'POST', body, headers: {} }, missing)
  assert.equal(missing.statusCode, 403)
  assert.equal(missing.body.code, 'QUICKCART_AUTH_UNAUTHORIZED')
  const wrong = response()
  await handler({ method: 'POST', body, headers: { 'x-url2video-journey-key': 'wrong' } }, wrong)
  assert.equal(wrong.statusCode, 403)
  const authorized = response()
  await handler({ method: 'POST', body, headers: { 'x-url2video-journey-key': 'test-journey-key' } }, authorized)
  assert.equal(authorized.statusCode, 202)
  assert.equal(calls, 1)
  assert.equal(JSON.stringify(authorized.body).includes('test-journey-key'), false)

  const readOnly = response()
  await handler({ method: 'POST', body: { url: 'https://example.com' }, headers: {} }, readOnly)
  assert.equal(readOnly.statusCode, 202)
  assert.equal(calls, 2)

  const unconfigured = createExploreHandler({ journeyKey: '', createJob: async () => { throw new Error('must not enqueue') } })
  const unconfiguredResponse = response()
  await unconfigured({ method: 'POST', body, headers: {} }, unconfiguredResponse)
  assert.equal(unconfiguredResponse.statusCode, 503)
  assert.equal(unconfiguredResponse.body.code, 'QUICKCART_AUTH_NOT_CONFIGURED')
})

test('explorer API maps authorization and malformed input errors safely', async () => {
  const denied = createExploreHandler({
    createJob: async () => {
      throw Object.assign(new Error('Not authorized'), { code: 'EXPLORER_ORIGIN_NOT_ALLOWED', status: 403 })
    },
  })
  const deniedResponse = response()
  await denied({ method: 'POST', body: {}, headers: {} }, deniedResponse)
  assert.equal(deniedResponse.statusCode, 403)
  assert.equal(deniedResponse.body.code, 'EXPLORER_ORIGIN_NOT_ALLOWED')

  const malformed = createExploreHandler({ createJob: async () => ({}) })
  const malformedResponse = response()
  await malformed({ method: 'POST', body: '{bad', headers: {} }, malformedResponse)
  assert.equal(malformedResponse.statusCode, 400)
})
