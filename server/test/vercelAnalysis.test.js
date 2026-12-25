import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeVercel, vercelAnalysisResponse } from '../src/vercelAnalysis.js'
import { ValidationError } from '../src/validation.js'

const rootUrl = 'https://instagram.com/example/'
const profilePageTwo = 'https://instagram.com/example/?max_id=next'
const postUrls = Array.from({ length: 7 }, (_, index) => `https://instagram.com/p/post-${index + 1}/`)

function html(title, body = '') {
  return `<html><head><title>${title}</title><meta name="description" content="${title} description."></head><body><h1>${title}</h1><p>${title} has a useful public sentence for analysis.</p>${body}</body></html>`
}

function fixtureFetch(failPost = null) {
  const pages = new Map([
    [rootUrl, html('Example profile', `${postUrls.slice(0, 4).map((url) => `<a href="${url}">Post</a>`).join('')}<a rel="next" href="${profilePageTwo}">Next</a>`)],
    [profilePageTwo, html('Example profile page two', postUrls.slice(4).map((url) => `<a href="${url}">Post</a>`).join(''))],
    ...postUrls.map((url, index) => [url, html(`Post ${index + 1}`, `<p>Public post ${index + 1} details.</p>`)]),
  ])
  const requested = []
  return {
    requested,
    fetchHtml: async (url) => {
      requested.push(url)
      if (url === failPost) throw new Error('blocked')
      if (!pages.has(url)) throw new Error(`unexpected ${url}`)
      return { finalUrl: url, html: pages.get(url) }
    },
  }
}

async function runToCompletion(fixture, batchSize = 2) {
  let cursor = null
  let result
  const responses = []
  do {
    result = await analyzeVercel({ url: rootUrl, cursor, fetchHtml: fixture.fetchHtml, batchSize })
    responses.push(vercelAnalysisResponse(result))
    cursor = result.nextCursor
  } while (cursor)
  return { result, responses }
}

test('Vercel analysis follows profile pagination and reads every discoverable post', async () => {
  const fixture = fixtureFetch()
  const { result, responses } = await runToCompletion(fixture)
  assert.equal(result.done, true)
  assert.equal(result.nextCursor, null)
  assert.equal(result.state.analysis.profile.posts.length, 7)
  assert.equal(result.state.analysis.profile.complete, true)
  assert.equal(result.state.analysis.coverage, 'public-profile-complete')
  assert.equal(result.state.analysis.pagesRead, 9)
  assert.equal(result.state.analysis.profile.profilePagesRead, 2)
  assert.equal(new Set(fixture.requested).size, 9)
  assert.ok(responses.length > 1)
  assert.ok(responses.slice(0, -1).every((response) => response.status === 'processing' && response.nextCursor))
  const finalResponse = responses.at(-1)
  assert.equal(finalResponse.status, 'completed')
  assert.equal(finalResponse.analysis.text, undefined)
  assert.equal(finalResponse.analysis.profile.postLimit, null)
  assert.equal(finalResponse.plan.version, 2)
})

test('blocked posts produce explicit incomplete coverage instead of a false complete result', async () => {
  const fixture = fixtureFetch(postUrls[2])
  const { result } = await runToCompletion(fixture)
  assert.equal(result.done, true)
  assert.equal(result.state.analysis.profile.posts.length, 6)
  assert.equal(result.state.analysis.profile.failedPosts, 1)
  assert.equal(result.state.analysis.profile.complete, false)
  assert.equal(result.state.analysis.coverage, 'public-profile-incomplete')
  assert.ok(result.state.analysis.warnings.some((warning) => warning.includes('could not be read')))
})

test('cursor cannot be used to fetch URLs outside the requested profile', async () => {
  const fixture = fixtureFetch()
  const first = await analyzeVercel({ url: rootUrl, fetchHtml: fixture.fetchHtml, batchSize: 1 })
  assert.ok(first.nextCursor)
  const state = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString('utf8'))
  state.queue[0].url = 'https://example.com/not-the-profile'
  const tampered = Buffer.from(JSON.stringify(state)).toString('base64url')
  await assert.rejects(analyzeVercel({ url: rootUrl, cursor: tampered, fetchHtml: fixture.fetchHtml }), ValidationError)
})

test('ordinary public pages complete in one Vercel invocation without raw text', async () => {
  const url = 'https://example.com/article'
  const result = await analyzeVercel({
    url,
    fetchHtml: async () => ({ finalUrl: url, html: html('Article title') }),
  })
  assert.equal(result.done, true)
  assert.equal(result.state.analysis.coverage, 'public-page')
  const response = vercelAnalysisResponse(result)
  assert.equal(response.analysis.text, undefined)
  assert.equal(response.meta.title, 'Article title')
})
