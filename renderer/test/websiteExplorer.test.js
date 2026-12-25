import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runWebsiteExplorer } from '../src/websiteExplorer.js'

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]

function job(overrides = {}) {
  return {
    id: 'explorer-test', kind: 'explore', url: 'https://example.com/',
    input: { maxPages: 2, maxDepth: 1, viewport: 'desktop', includeImages: true },
    authorizedOrigins: ['https://example.com'],
    ...overrides,
  }
}

test('explorer rejects unauthorized origins before launching a browser', async () => {
  let launched = false
  await assert.rejects(runWebsiteExplorer(job({ authorizedOrigins: ['https://allowed.example'] }), {
    lookupFn: publicLookup,
    launch: async () => { launched = true; throw new Error('should not launch') },
  }), /not in the explorer authorization/)
  assert.equal(launched, false)
})

test('explorer honors cancellation before browser launch', async () => {
  const controller = new AbortController()
  controller.abort()
  let launched = false
  await assert.rejects(runWebsiteExplorer(job(), {
    signal: controller.signal,
    lookupFn: publicLookup,
    launch: async () => { launched = true; throw new Error('should not launch') },
  }), /canceled/)
  assert.equal(launched, false)
})

test('Chromium does not follow an external explorer redirect', { timeout: 60_000 }, async (t) => {
  const requests = []
  let error
  try {
    await runWebsiteExplorer(job({ input: { maxPages: 1, maxDepth: 0 } }), {
      lookupFn: publicLookup,
      fetchBuffer: async (url) => {
        requests.push(url)
        return {
          body: Buffer.alloc(0), contentType: 'text/html', statusCode: 302,
          redirectUrl: 'https://evil.example/landing', headers: {},
        }
      },
    })
  } catch (caught) {
    error = caught
  }
  if (String(error?.message).includes('Chromium could not be launched')) {
    t.skip(`Chromium runtime unavailable: ${error.message}`)
    return
  }
  assert.ok(error, 'external redirect should prevent a completed exploration')
  assert.ok(requests.length > 0)
  assert.ok(requests.every((url) => url.startsWith('https://example.com/')))
})

test('Chromium explores a bounded public journey without submitting forms', { timeout: 60_000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-explorer-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const requests = []
  const store = {
    saveExplorerScreenshot: async (id, pageId, filePath) => ({
      url: `/api/jobs/${id}/explorer/${pageId}`,
      size: (await fs.stat(filePath)).size,
    }),
  }
  try {
    const report = await runWebsiteExplorer(job(), {
      directory,
      store,
      lookupFn: publicLookup,
      fetchBuffer: async (url, _base, options) => {
        requests.push({ url, method: options.method })
        const about = url.includes('/about')
        const html = about
          ? '<!doctype html><title>About Example</title><h1>About us</h1><p>Public information.</p>'
          : '<!doctype html><title>Example Studio</title><h1>Build better videos</h1><a href="/about">About</a><a href="https://evil.example/">External</a><form action="/submit" method="post"><input name="password" type="password" value="do-not-record"><button>Send</button></form>'
        return {
          body: Buffer.from(html), contentType: 'text/html', statusCode: 200,
          headers: { 'content-type': 'text/html' },
        }
      },
    })
    assert.equal(report.pages.length, 2)
    assert.equal(report.formSubmissions, 0)
    assert.equal(report.pages[0].forms[0].method, 'POST')
    assert.ok(report.pages[0].screenshot.url.includes('/explorer/page-1'))
    assert.ok(!JSON.stringify(report).includes('do-not-record'))
    assert.ok(requests.every((request) => ['GET', 'HEAD'].includes(request.method)))
    assert.ok(!report.pages.some((page) => page.url.includes('evil.example')))
    assert.equal(report.intelligence.audience, null)
  } catch (error) {
    if (String(error?.message).includes('Chromium could not be launched')) {
      t.skip(`Chromium runtime unavailable: ${error.message}`)
      return
    }
    throw error
  }
})
