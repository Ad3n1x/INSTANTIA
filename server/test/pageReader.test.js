import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { extractPage, fetchPublicHtml, profileInfo, profileLinks, validatePublicUrl } from '../src/pageReader.js'
import { ValidationError } from '../src/validation.js'

test('extracts public metadata, text, images, and profile links', () => {
  const page = extractPage(`
    <html><head><title>Example profile</title>
      <meta property="og:description" content="A public profile description.">
      <meta property="og:image" content="/profile.jpg">
      <meta property="og:type" content="profile">
    </head><body><h1>Example profile</h1><p>A useful public paragraph.</p>
      <a href="/p/abc/">First post</a><a rel="next" href="/profile?page=2">Next</a>
      <img src="/post.jpg">
    </body></html>
  `, 'https://example.com/profile')
  assert.equal(page.title, 'Example profile')
  assert.equal(page.description, 'A public profile description.')
  assert.deepEqual(page.images, ['https://example.com/profile.jpg', 'https://example.com/post.jpg'])
  assert.equal(page.profileMeta, true)
  const profile = profileInfo('https://example.com/profile', page)
  assert.equal(profile.platform, 'web')
  assert.deepEqual(profileLinks(page, profile, 'https://example.com/profile').pages.map((url) => url), ['https://example.com/profile?page=2'])
})

test('rejects private network URLs and credentials', async () => {
  await assert.rejects(validatePublicUrl('http://127.0.0.1/'), ValidationError)
  await assert.rejects(validatePublicUrl('http://[::1]/'), ValidationError)
  await assert.rejects(validatePublicUrl('https://user:pass@example.com/'), ValidationError)
  await assert.rejects(validatePublicUrl('http://localhost/'), ValidationError)
  await assert.rejects(validatePublicUrl('https://rebind.example/', {
    lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
  }), ValidationError)
})

test('page transport uses the addresses validated during DNS resolution', async () => {
  let received
  const response = Readable.from(['<html><body>Public page</body></html>'])
  response.statusCode = 200
  response.headers = { 'content-type': 'text/html; charset=utf-8' }
  const result = await fetchPublicHtml('https://example.com/article', {
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async (parsed, addresses) => {
      received = { hostname: parsed.hostname, addresses }
      return response
    },
  })
  assert.match(result.html, /Public page/)
  assert.equal(received.hostname, 'example.com')
  assert.deepEqual(received.addresses, [{ address: '93.184.216.34', family: 4 }])
})
