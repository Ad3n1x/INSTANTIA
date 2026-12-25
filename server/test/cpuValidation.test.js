import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCpuRenderInput, sanitizeAnalysis } from '../src/cpuValidation.js'

const completeProfile = {
  sourceUrl: 'https://www.youtube.com/@example',
  title: 'Example channel', description: 'Public videos', headings: [], keyPoints: ['A public update'],
  images: [], pagesRead: 2, coverage: 'public-profile-complete', warnings: [], sources: [],
  profile: {
    platform: 'youtube', handle: 'example', posts: [{ url: 'https://www.youtube.com/watch?v=abc', title: 'Post', description: 'Text' }],
    postLimit: null, complete: true, discoveredPosts: 1, failedPosts: 0, profilePagesRead: 1, profilePagesDiscovered: 1,
  },
}

test('CPU input keeps Phonon compatibility and disables GPU clips', () => {
  const input = parseCpuRenderInput({ url: 'https://example.com', voice: 'maeve', aiClips: true, script: 'Hello.' })
  assert.equal(input.voice, 'maeve')
  assert.equal(input.options.aiClips, false)
  assert.equal(input.script, 'Hello.')
  assert.equal(input.options.browserCapture, false)
  assert.equal(parseCpuRenderInput({ url: 'https://example.com', browserCapture: true }).options.browserCapture, true)
  assert.throws(() => parseCpuRenderInput({ url: 'https://example.com', voice: 'unknown' }), /Unknown narration voice/)
  assert.throws(() => parseCpuRenderInput({ url: 'https://example.com', script: 'x'.repeat(12_001) }), /limited/)
})

test('analysis payload excludes raw text and incomplete profiles cannot render', () => {
  const safe = sanitizeAnalysis({ ...completeProfile, text: 'secret raw document' })
  assert.equal('text' in safe, false)
  assert.equal(safe.profile.complete, true)
  assert.throws(() => parseCpuRenderInput({ url: completeProfile.sourceUrl, analysis: { ...completeProfile, profile: { ...completeProfile.profile, complete: false } } }), (error) => error.status === 409)
  assert.throws(() => parseCpuRenderInput({ url: completeProfile.sourceUrl, analysis: { ...completeProfile, profile: { ...completeProfile.profile, failedPosts: 1 } } }), (error) => error.status === 409)
  assert.throws(() => parseCpuRenderInput({ url: completeProfile.sourceUrl }), (error) => error.status === 409)
  assert.equal(parseCpuRenderInput({ url: 'https://example.com' }).analysis, null)
})
