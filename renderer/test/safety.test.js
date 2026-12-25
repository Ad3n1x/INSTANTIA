import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { fetchPublicBuffer, fetchPublicImage, resolvePublicUrl, validatePublicUrl } from '../src/safety.js'

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]

function imageResponse(body = 'image bytes') {
  const response = Readable.from([Buffer.from(body)])
  response.statusCode = 200
  response.headers = { 'content-type': 'image/png' }
  return response
}

test('public URL resolution rejects private DNS answers', async () => {
  await assert.rejects(
    validatePublicUrl('https://rebind.example/image.png', {
      lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
    }),
    /Private network/,
  )
  const resolved = await resolvePublicUrl('https://example.com/image.png', { lookupFn: publicLookup })
  assert.equal(resolved.addresses[0].address, '93.184.216.34')
})

test('browser resources allow their declared media type without an HTML allowlist', async () => {
  const result = await fetchPublicBuffer('https://example.com/image.png', null, {
    lookupFn: publicLookup,
    allowedContentTypes: null,
    request: async () => imageResponse(),
  })
  assert.equal(result.contentType, 'image/png')
  assert.equal(result.body.toString(), 'image bytes')
})

test('image transport receives the validated addresses and enforces content limits', async () => {
  let received
  const body = await fetchPublicImage('https://example.com/image.png', null, {
    lookupFn: publicLookup,
    request: async (parsed, addresses) => {
      received = { hostname: parsed.hostname, addresses }
      return imageResponse()
    },
  })
  assert.equal(body.toString(), 'image bytes')
  assert.equal(received.hostname, 'example.com')
  assert.deepEqual(received.addresses, [{ address: '93.184.216.34', family: 4 }])
  await assert.rejects(fetchPublicImage('https://example.com/image.png', null, {
    lookupFn: publicLookup, maxBytes: 3, request: async () => imageResponse('too large'),
  }), /too large/)
})

test('public resource redirects can be restricted to an explicit origin policy', async () => {
  const redirect = Readable.from([])
  redirect.statusCode = 302
  redirect.headers = { location: 'https://outside.example/redirected' }
  await assert.rejects(fetchPublicBuffer('https://example.com/start', null, {
    lookupFn: publicLookup,
    request: async () => redirect,
    allowRedirect: (url) => new URL(url).origin === 'https://example.com',
  }), /outside the allowed origin policy/)
})
