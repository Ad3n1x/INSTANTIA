import test from 'node:test'
import assert from 'node:assert/strict'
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
