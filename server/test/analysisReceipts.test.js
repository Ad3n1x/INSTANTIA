import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAnalyzeHandler } from '../../api/analyze.js'
import { analyzeVercel } from '../src/vercelAnalysis.js'
import { createVercelRenderJob } from '../src/vercelJobs.js'
import { VercelJobStore } from '../../renderer/src/store.js'

const rootUrl = 'https://instagram.com/example/'
const secondProfilePage = 'https://instagram.com/example/?max_id=next'
const posts = ['https://instagram.com/p/one/', 'https://instagram.com/p/two/']

function html(title, links = '') {
  return `<html><head><title>${title}</title><meta name="description" content="${title} description."></head><body><h1>${title}</h1><p>${title} has a useful public sentence.</p>${links}</body></html>`
}

function fixtureFetch() {
  const pages = new Map([
    [rootUrl, html('Example profile', `<a href="${posts[0]}">One</a><a rel="next" href="${secondProfilePage}">Next</a>`)],
    [secondProfilePage, html('Example profile page two', `<a href="${posts[1]}">Two</a>`)],
    ...posts.map((url, index) => [url, html(`Post ${index + 1}`)]),
  ])
  return async (url) => {
    if (!pages.has(url)) throw new Error(`unexpected ${url}`)
    return { finalUrl: url, html: pages.get(url) }
  }
}

function mockResponse() {
  return {
    statusCode: 0, body: null, headers: {},
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.statusCode = code; return this },
    json(value) { this.body = value; return this },
  }
}

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-analysis-receipts-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const store = new VercelJobStore({ localDir: directory })
  const fetchHtml = fixtureFetch()
  const handler = createAnalyzeHandler({
    storeFactory: () => store,
    analyze: (args) => analyzeVercel({ ...args, fetchHtml, batchSize: 1 }),
  })
  const call = async (body) => {
    const res = mockResponse()
    await handler({ method: 'POST', body, query: {} }, res)
    return res
  }
  return { store, call }
}

test('HTTP analysis uses revisioned server receipts and reuses only the final evidence', async (t) => {
  const { store, call } = await fixture(t)
  let cursor = null
  let firstCursor = null
  let final = null
  let responses = 0
  do {
    const res = await call({ url: rootUrl, cursor })
    assert.equal(res.statusCode, 200, JSON.stringify(res.body))
    assert.ok(res.body.analysisJobId)
    assert.equal(res.body.analysis.text, undefined)
    if (!firstCursor) firstCursor = res.body.nextCursor
    cursor = res.body.nextCursor
    final = res.body
    responses += 1
    assert.ok(responses < 20, 'pagination did not terminate')
  } while (cursor)
  assert.equal(final.status, 'completed')
  assert.equal(final.analysis.profile.complete, true)
  assert.equal(final.analysis.profile.posts.length, 2)
  assert.equal(final.nextCursor, null)
  assert.ok(responses > 2)

  const stale = await call({ url: rootUrl, cursor: firstCursor })
  assert.equal(stale.statusCode, 409)
  const legacy = await call({ url: rootUrl, cursor: Buffer.from('{"v":1}').toString('base64url') })
  assert.equal(legacy.statusCode, 400)

  const created = await createVercelRenderJob({
    url: rootUrl, analysisJobId: final.analysisJobId,
    analysis: { ...final.analysis, title: 'Forged title', profile: { ...final.analysis.profile, complete: false } },
  }, { store, queue: { send: async () => ({ messageId: 'message-receipt' }) } })
  assert.equal(created.analysis.title, 'Example profile')
  assert.equal(created.analysis.profile.posts.length, 2)
  assert.equal(created.analysis.profile.complete, true)
  assert.equal(created.analysisJobId, final.analysisJobId)
})

test('a receipt cannot be resumed for a different source URL', async (t) => {
  const { call } = await fixture(t)
  const first = await call({ url: rootUrl })
  assert.equal(first.statusCode, 200)
  const other = await call({ url: 'https://instagram.com/other/', cursor: first.body.nextCursor })
  assert.equal(other.statusCode, 400)
})
