import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchMeta } from '../src/metadata.js'

const offlineReader = async () => { throw new Error('offline') }

test('metadata recognizes YouTube and direct video links without network access', async () => {
  const youtube = await fetchMeta('https://www.youtube.com/watch?v=abc123', { readPage: offlineReader })
  assert.equal(youtube.kind, 'youtube')
  assert.equal(youtube.kindLabel, 'YouTube Video')
  assert.equal(youtube.youtubeId, 'abc123')
  assert.equal(youtube.image, 'https://img.youtube.com/vi/abc123/maxresdefault.jpg')

  const short = await fetchMeta('https://youtu.be/abc123', { readPage: offlineReader })
  assert.equal(short.youtubeId, 'abc123')

  const file = await fetchMeta('https://cdn.example.com/demo.mp4', { readPage: offlineReader })
  assert.equal(file.kind, 'video-file')
  assert.equal(file.kindLabel, 'Video File')
})

test('metadata uses the secured page reader and retains offline fallback', async () => {
  const meta = await fetchMeta('https://example.com/article', {
    readPage: async () => ({
      page: { title: 'Pinned title', description: 'Pinned description', images: ['https://example.com/image.jpg'] },
    }),
  })
  assert.equal(meta.title, 'Pinned title')
  assert.equal(meta.description, 'Pinned description')
  assert.equal(meta.image, 'https://example.com/image.jpg')
  assert.equal(meta.screenshot, null)

  const fallback = await fetchMeta('https://example.com/article', { readPage: offlineReader })
  assert.equal(fallback.title, 'Article')
  assert.equal(fallback.description, '')
  await assert.rejects(fetchMeta('http://127.0.0.1/private'), /Private network/)
  await assert.rejects(fetchMeta('http://127.0.0.1/private.mp4'), /Private network/)
})
