import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchMeta } from '../src/metadata.js'

test('metadata recognizes YouTube and direct video links without network access', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  const youtube = await fetchMeta('https://www.youtube.com/watch?v=abc123')
  assert.equal(youtube.kind, 'youtube')
  assert.equal(youtube.kindLabel, 'YouTube Video')
  assert.equal(youtube.youtubeId, 'abc123')
  assert.equal(youtube.image, 'https://img.youtube.com/vi/abc123/maxresdefault.jpg')

  const short = await fetchMeta('https://youtu.be/abc123')
  assert.equal(short.youtubeId, 'abc123')

  const file = await fetchMeta('https://cdn.example.com/demo.mp4')
  assert.equal(file.kind, 'video-file')
  assert.equal(file.kindLabel, 'Video File')
})
