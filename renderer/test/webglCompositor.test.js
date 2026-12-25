import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { launchChromium } from '../src/browserCapture.js'

test('WebGL compositor draws a real canvas texture and reports GL errors', { timeout: 60_000 }, async (t) => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../src/lib/webglCompositor.ts', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'WebGLCompositorTest',
  })
  let browser
  try {
    browser = await launchChromium()
  } catch (error) {
    t.skip(`Chromium runtime unavailable: ${error.message}`)
    return
  }
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent('<html><body></body></html>')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(() => {
    const source = document.createElement('canvas')
    source.width = 64
    source.height = 64
    const context = source.getContext('2d')
    context.fillStyle = '#ff0000'
    context.fillRect(0, 0, 64, 64)
    const compositor = window.WebGLCompositorTest.createWebGLCompositor(64, 64)
    if (!compositor) return { supported: false }
    compositor.draw(source, 1)
    const gl = compositor.canvas.getContext('webgl')
    const pixel = new Uint8Array(4)
    gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    const error = gl.getError()
    compositor.dispose()
    return { supported: true, pixel: Array.from(pixel), error }
  })
  assert.equal(result.supported, true, 'WebGL should be available in the test Chromium')
  assert.equal(result.error, 0)
  assert.ok(result.pixel[0] > 200, `expected a red texture pixel, got ${result.pixel}`)
})
