import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { capturePublicPage } from '../src/browserCapture.js'

test('browser capture rejects private URLs before launching Chromium', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-browser-private-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  await assert.rejects(capturePublicPage('http://127.0.0.1/private', { directory }), /Private network/)
})

test('Chromium captures a real rendered page to a bounded PNG', { timeout: 60_000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-browser-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  try {
    const result = await capturePublicPage('https://example.com/article', {
      directory, width: 640, height: 360,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchBuffer: async () => ({
        body: Buffer.from('<!doctype html><html><head><title>Capture test</title></head><body style="background:#123;color:white;font:32px sans-serif"><h1>Real Chromium capture</h1></body></html>'),
        contentType: 'text/html',
      }),
    })
    const metadata = await sharp(result.path).metadata()
    assert.equal(metadata.width, 640)
    assert.equal(metadata.height, 360)
    assert.ok((await fs.stat(result.path)).size > 1000)
  } catch (error) {
    // A development host without Chromium's Linux libraries gets an explicit
    // skip; the Docker image installs those libraries and runs this test.
    if (String(error?.message).includes('Chromium could not be launched')) {
      t.skip(`Chromium runtime unavailable: ${error.message}`)
      return
    }
    throw error
  }
})
