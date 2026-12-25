import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import {
  assertExplorerAuthorized,
  explorerViewport,
  normalizeOrigin,
  parseAllowedOrigins,
} from '../src/explorerPolicy.js'
import { fetchPublicBuffer } from '../src/safety.js'

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]

function response(statusCode, headers, body = '') {
  const value = Readable.from([Buffer.from(body)])
  value.statusCode = statusCode
  value.headers = headers
  return value
}

test('explorer origins are canonical and authorization fails closed', () => {
  assert.equal(normalizeOrigin('HTTPS://Example.COM:443/path'), 'https://example.com')
  assert.deepEqual(parseAllowedOrigins('https://example.com, https://allowed.example'), ['https://example.com', 'https://allowed.example'])
  assert.throws(() => normalizeOrigin('https://user:pass@example.com'), /credentials/)
  assert.throws(() => assertExplorerAuthorized('https://example.com', []), /not configured/)
  assert.throws(() => assertExplorerAuthorized('https://evil.example', ['https://example.com']), /not in/)
  assert.equal(assertExplorerAuthorized('https://example.com/path', ['https://example.com']), 'https://example.com')
  assert.deepEqual(explorerViewport('mobile'), { name: 'mobile', width: 390, height: 844 })
  assert.throws(() => explorerViewport('constructor'), /Unknown explorer viewport/)
  assert.throws(() => explorerViewport('__proto__'), /Unknown explorer viewport/)
})

test('explorer redirects cannot escape the authorized origin allowlist', async () => {
  const requests = []
  await assert.rejects(fetchPublicBuffer('https://example.com/start', null, {
    lookupFn: publicLookup,
    allowedOrigins: ['https://example.com'],
    request: async (parsed) => {
      requests.push(parsed.hostname)
      return response(302, { location: 'https://evil.example/landing' })
    },
  }), /outside the authorized origin/)
  assert.deepEqual(requests, ['example.com'])
})

test('authenticated transport forwards bounded POST bodies and does not follow POST redirects', async () => {
  let seen
  const result = await fetchPublicBuffer('https://example.com/api/auth/login', null, {
    lookupFn: publicLookup,
    method: 'POST', allowedMethods: ['POST'], body: '{"email":"test@example.test"}',
    headers: { 'content-type': 'application/json' }, allowErrorStatuses: true,
    request: async (_parsed, _addresses, options) => {
      seen = options
      return response(200, { 'content-type': 'application/json' }, '{"ok":true}')
    },
  })
  assert.equal(seen.method, 'POST')
  assert.equal(seen.body, '{"email":"test@example.test"}')
  assert.equal(result.body.toString(), '{"ok":true}')

  let requests = 0
  await assert.rejects(fetchPublicBuffer('https://example.com/api/auth/login', null, {
    lookupFn: publicLookup,
    method: 'POST', allowedMethods: ['POST'], body: '{}',
    request: async () => {
      requests += 1
      return response(302, { location: '/api/auth/verify-otp' })
    },
  }), /redirects are not followed/)
  assert.equal(requests, 1)
})

test('explorer can return a redirect to the browser without following it in Node', async () => {
  let method
  const result = await fetchPublicBuffer('https://example.com/start', null, {
    lookupFn: publicLookup,
    allowedOrigins: ['https://example.com'],
    followRedirects: false,
    method: 'HEAD',
    request: async (_parsed, _addresses, options) => {
      method = options.method
      return response(302, { location: '/next', 'content-type': 'text/html' })
    },
  })
  assert.equal(method, 'HEAD')
  assert.equal(result.statusCode, 302)
  assert.equal(result.redirectUrl, 'https://example.com/next')
})
