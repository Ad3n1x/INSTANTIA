import test from 'node:test'
import assert from 'node:assert/strict'
import { canResumeExplorerJob, canReuseExplorerJob, explorerLinkMeta, explorerSceneCount, explorerStoryboard, isExplorerTimeout } from '../../src/lib/explorer.ts'
import { isProfileUrl } from '../../src/lib/urlTools.ts'

const report = {
  mode: 'read-only',
  sourceUrl: 'https://example.com/',
  pages: [{ id: 'page-1', url: 'https://example.com/', title: 'Example', headings: ['Build better videos'], screenshot: { url: '/api/jobs/explorer-test/explorer/page-1' } }],
  failures: [],
  intelligence: {
    sourceUrl: 'https://example.com/', title: 'Example Studio', description: 'A public product page.',
    observedFacts: [{ text: 'Heading: Build better videos', sourceUrl: 'https://example.com/' }],
    featureCandidates: [], navigationPaths: [], branding: { colors: ['#a1b2c3'] },
    images: ['https://example.com/image.jpg'], audience: null, sellingPoints: [], assumptions: ['Human review required.'],
  },
  plan: { scenes: [
    { id: 'hook', type: 'hook', title: 'Example Studio', body: 'Discover Example Studio.', narration: 'Discover Example Studio.', image: 'https://example.com/image.jpg', duration: 6 },
    { id: 'point-1', type: 'image', title: 'Heading: Build better videos', body: 'Heading: Build better videos', narration: '', image: null, duration: 6 },
    { id: 'outro', type: 'outro', title: 'example.com', body: 'https://example.com/', narration: 'Explore Example.', image: null, duration: 6 },
  ] },
  formSubmissions: 0,
  warnings: ['Forms were not submitted.'],
}

test('explorer evidence becomes existing Studio metadata without inventing claims', () => {
  const meta = explorerLinkMeta(report)
  assert.equal(meta.url, 'https://example.com/')
  assert.equal(meta.title, 'Example Studio')
  assert.equal(meta.analysis.pagesRead, 1)
  assert.equal(meta.analysis.coverage, 'read-only-website-exploration')
  assert.deepEqual(meta.analysis.keyPoints, ['Heading: Build better videos'])
  assert.equal(meta.screenshot, '/api/jobs/explorer-test/explorer/page-1')
  assert.equal(meta.analysis.audience, undefined)
})

test('explorer storyboard preserves scenes and distributes an exact editable duration', () => {
  const scenes = explorerStoryboard(report, 10)
  assert.equal(explorerSceneCount(report), 3)
  assert.equal(scenes.length, 3)
  assert.equal(scenes.reduce((sum, scene) => sum + scene.duration, 0), 10)
  assert.deepEqual(scenes.map((scene) => scene.duration), [4, 3, 3])
  assert.equal(scenes[1].narration, 'Heading: Build better videos')
  assert.equal(scenes[1].image, null)
  assert.equal(scenes[0].image, 'https://example.com/image.jpg')
})

test('explorer storyboard never produces an impossible short timeline', () => {
  const manyScenes = { ...report, plan: { scenes: Array.from({ length: 12 }, (_, index) => ({ ...report.plan.scenes[0], id: `scene-${index}` })) } }
  const scenes = explorerStoryboard(manyScenes, 6)
  assert.equal(scenes.length, 12)
  assert.equal(scenes.reduce((sum, scene) => sum + scene.duration, 0), 12)
  assert.deepEqual(explorerStoryboard({ ...report, plan: { scenes: [] } }, 18), [])
})

test('only a queued or processing job for the same URL can be resumed', () => {
  const url = 'https://example.com/'
  assert.equal(canResumeExplorerJob({ url, status: 'queued' }, url), true)
  assert.equal(canResumeExplorerJob({ url, status: 'processing' }, url), true)
  assert.equal(canResumeExplorerJob({ url, status: 'completed' }, url), false)
  assert.equal(canResumeExplorerJob({ url: 'https://other.example/', status: 'processing' }, url), false)
  assert.equal(canResumeExplorerJob(null, url), false)
})

test('a completed explorer report can supply analysis without another crawl', () => {
  const url = 'https://example.com/'
  assert.equal(canReuseExplorerJob({ url, status: 'completed' }, url), true)
  assert.equal(canReuseExplorerJob({ url, status: 'processing' }, url), true)
  assert.equal(canReuseExplorerJob({ url, status: 'failed' }, url), false)
  assert.equal(canReuseExplorerJob({ url: 'https://other.example/', status: 'completed' }, url), false)
})

test('explorer timeout detection preserves the distinction from other failures', () => {
  assert.equal(isExplorerTimeout(new Error('Website exploration timed out; the job can be checked again later')), true)
  assert.equal(isExplorerTimeout(new Error('Website exploration failed')), false)
  assert.equal(isExplorerTimeout('Website exploration timed out'), false)
})

test('profile roots stay on complete-profile analysis instead of landing-page exploration', () => {
  assert.equal(isProfileUrl('https://instagram.com/example/'), true)
  assert.equal(isProfileUrl('https://instagram.com/p/post-1/'), false)
  assert.equal(isProfileUrl('https://tiktok.com/@example'), true)
  assert.equal(isProfileUrl('https://www.youtube.com/@example'), true)
  assert.equal(isProfileUrl('https://youtu.be/@example'), true)
  assert.equal(isProfileUrl('https://www.youtube.com/channel'), true)
  assert.equal(isProfileUrl('https://www.youtube.com/watch?v=example'), false)
  assert.equal(isProfileUrl('https://example.com/article'), false)
})
