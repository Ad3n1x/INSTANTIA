import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { explorePublicWebsite } from '../src/websiteExplorer.js'

test('exploration requires an output directory', async () => {
  await assert.rejects(() => explorePublicWebsite('https://example.com'), /output directory/)
})

test('private starting URLs are rejected before Chromium launches', async () => {
  let launched = false
  await assert.rejects(() => explorePublicWebsite('http://127.0.0.1', {
    directory: '/tmp/instantia-test',
    browserLauncher: async () => { launched = true; throw new Error('unexpected launch') },
  }), /Private network/)
  assert.equal(launched, false)
})

test('invalid allowed origins are rejected before Chromium launches', async () => {
  let launched = false
  await assert.rejects(() => explorePublicWebsite('https://example.com', {
    directory: '/tmp/instantia-test', allowedOrigins: ['file:///etc/passwd'],
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    browserLauncher: async () => { launched = true; throw new Error('unexpected launch') },
  }), /Only public HTTP/)
  assert.equal(launched, false)
})

test('an aborted exploration stops before Chromium launches', async () => {
  const controller = new AbortController()
  controller.abort()
  let launched = false
  await assert.rejects(() => explorePublicWebsite('https://example.com', {
    directory: '/tmp/instantia-test', signal: controller.signal,
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    browserLauncher: async () => { launched = true; throw new Error('unexpected launch') },
  }), { name: 'AbortError' })
  assert.equal(launched, false)
})

test('exploration maps same-origin pages and records controls without submitting forms', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'instantia-explorer-'))
  let capturedRoute
  let fetchCalls = 0
  const fakePage = (url) => ({
    currentUrl: url,
    handlers: {},
    setDefaultTimeout() {},
    on(name, handler) { this.handlers[name] = handler },
    async goto(next) { this.currentUrl = next },
    async waitForTimeout() {},
    async evaluate() {
      return {
        url: this.currentUrl,
        title: this.currentUrl.endsWith('/pricing') ? 'Pricing' : 'Home',
        description: 'A sample product website',
        headings: ['Product'],
        text: 'Explore the product',
        links: [
          { text: 'Pricing', href: 'https://example.com/pricing' },
          { text: 'External', href: 'https://outside.example/page' },
        ],
        controls: [{ tag: 'button', label: 'Get started', disabled: false }],
        forms: [{ method: 'post', action: 'https://example.com/signup', fields: [] }],
      }
    },
    async screenshot({ path: filePath }) { await fs.writeFile(filePath, 'png-fixture') },
    url() { return this.currentUrl },
    async close() {},
    async opener() { return null },
  })
  const fakeContext = {
    setDefaultTimeout() {},
    async route(_pattern, handler) { capturedRoute = handler },
    on() {},
    async newPage() { return fakePage('about:blank') },
    async close() {},
  }
  const fakeBrowser = {
    async newContext() { return fakeContext },
    async close() {},
  }
  try {
    const result = await explorePublicWebsite('https://example.com', {
      directory,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      browserLauncher: async () => fakeBrowser,
      fetchBuffer: async () => { fetchCalls += 1; return { finalUrl: 'https://example.com', body: Buffer.from(''), contentType: 'text/html' } },
    })
    assert.equal(result.pageCount, 2)
    assert.equal(result.pages[0].title, 'Home')
    assert.equal(result.pages[1].title, 'Pricing')
    assert.equal(result.pages[0].controls[0].label, 'Get started')
    assert.equal(result.pages[0].forms[0].method, 'post')
    assert.equal(result.safety.submittedForms, false)
    assert.equal(result.visitedUrls.some((url) => url.includes('outside.example')), false)
    assert.equal(fetchCalls, 0)

    let aborted = false
    await capturedRoute({
      request: () => ({ url: () => 'https://outside.example/image.png', method: () => 'GET', headers: () => ({}) }),
      abort: async () => { aborted = true },
      continue: async () => {},
      fulfill: async () => {},
    })
    assert.equal(aborted, true)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})

test('allowed origin input must be an explicit list', async () => {
  await assert.rejects(() => explorePublicWebsite('https://example.com', {
    directory: '/tmp/instantia-test', allowedOrigins: 'https://other.example',
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    browserLauncher: async () => { throw new Error('unexpected launch') },
  }), /Allowed origins must be an array/)
})
