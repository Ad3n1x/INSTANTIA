import test from 'node:test'
import assert from 'node:assert/strict'
import { requestOidcToken } from '../src/vercelAuth.js'
import { createJobsHandler } from '../../api/jobs.js'

test('Vercel request OIDC token supports Node and web request headers', () => {
  assert.equal(requestOidcToken({ headers: { 'x-vercel-oidc-token': '  request-token  ' } }), 'request-token')
  assert.equal(requestOidcToken({ headers: new Headers({ 'x-vercel-oidc-token': 'web-request-token' }) }), 'web-request-token')
  assert.equal(requestOidcToken({ headers: {} }), undefined)
  assert.equal(requestOidcToken({}), undefined)
})

test('enqueue failures classify the stage without returning SDK details', async (t) => {
  const handler = createJobsHandler({
    createJob: async () => {
      const error = new Error('Failed to get OIDC token: request-token')
      error.vercelStage = 'queue'
      throw error
    },
  })
  const response = {
    statusCode: null,
    body: null,
    setHeader() {},
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
  const originalError = console.error
  console.error = () => {}
  t.after(() => { console.error = originalError })
  await handler({ method: 'POST', body: {}, headers: {} }, response)
  assert.equal(response.statusCode, 503)
  assert.equal(response.body.stage, 'queue')
  assert.equal(response.body.reason, 'authentication')
  assert.equal(JSON.stringify(response.body).includes('request-token'), false)
})

test('enqueue handler forwards the request token without exposing it', async () => {
  let received
  const handler = createJobsHandler({
    createJob: async (_body, options) => {
      received = options
      return { id: 'job-1', status: 'queued' }
    },
  })
  const response = {
    statusCode: null,
    body: null,
    setHeader() {},
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
  await handler({
    method: 'POST', body: { url: 'https://example.com' },
    headers: { 'x-vercel-oidc-token': 'request-token' },
  }, response)
  assert.equal(response.statusCode, 202)
  assert.equal(received.oidcToken, 'request-token')
  assert.equal(JSON.stringify(response.body).includes('request-token'), false)
})
