import test from 'node:test'
import assert from 'node:assert/strict'
import { extractPage, profileInfo, profileLinks, validatePublicUrl } from '../src/pageReader.js'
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
})
