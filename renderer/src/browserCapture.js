import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fetchPublicBuffer, resolvePublicUrl } from './safety.js'

const MAX_BROWSER_RESOURCE_BYTES = 8 * 1024 * 1024

function abortError() {
  const error = new Error('Browser capture was canceled')
  error.name = 'AbortError'
  return error
}

function checkAborted(signal) {
  if (signal?.aborted) throw abortError()
}

export async function launchChromium() {
  const [{ chromium }, { default: sparticuz }] = await Promise.all([
    import('playwright-core'),
    import('@sparticuz/chromium'),
  ])
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || await sparticuz.executablePath()
  // The serverless package includes flags intended to disable browser
  // security. Capture does not need them, so retain normal same-origin and
  // mixed-content protections while routing public traffic through our fetcher.
  const args = sparticuz.args.filter((argument) => ![
    '--disable-web-security', '--allow-running-insecure-content',
  ].includes(argument))
  // Routed requests are fulfilled by Node. Any unrouted browser DNS lookup
  // fails closed, including background requests not covered by the route.
  args.push('--host-resolver-rules=MAP * ~NOTFOUND')
  const bundledLibs = path.join(os.tmpdir(), 'al2023', 'lib')
  const env = { ...process.env }
  if (existsSync(bundledLibs)) {
    env.LD_LIBRARY_PATH = [bundledLibs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':')
  }
  try {
    return await chromium.launch({ executablePath, args, env, headless: true })
  } catch (error) {
    throw new Error(`Chromium could not be launched: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Capture a real public webpage in Chromium.
 *
 * Every HTTP(S) request is fulfilled by the bounded, DNS-pinned Node fetcher;
 * WebSockets are closed. This is deliberately slower than page.goto alone but
 * prevents the browser from bypassing the public-network checks.
 */
export async function capturePublicPage(url, {
  width = 1280,
  height = 720,
  directory,
  signal,
  timeoutMs = 20_000,
  fetchBuffer = fetchPublicBuffer,
  lookupFn,
} = {}) {
  checkAborted(signal)
  if (!directory) throw new Error('A capture directory is required')
  await resolvePublicUrl(url, { lookupFn })
  await fs.mkdir(directory, { recursive: true })
  const browser = await launchChromium()
  let context
  try {
    context = await browser.newContext({
      viewport: { width, height }, deviceScaleFactor: 1,
      userAgent: 'URL2VIDEO-public-capture/1.0', serviceWorkers: 'block',
    })
    await context.route('**/*', async (route) => {
      const request = route.request()
      const requestUrl = request.url()
      if (!/^https?:\/\//i.test(requestUrl)) {
        if (/^(data|blob|about):/i.test(requestUrl)) await route.continue()
        else await route.abort('blockedbyclient')
        return
      }
      if (!['GET', 'HEAD'].includes(request.method()) || signal?.aborted) {
        await route.abort('blockedbyclient')
        return
      }
      try {
        const result = await fetchBuffer(requestUrl, null, {
          maxBytes: MAX_BROWSER_RESOURCE_BYTES,
          timeoutMs, lookupFn,
          headers: {
            'user-agent': request.headers()['user-agent'] || 'URL2VIDEO-public-capture/1.0',
            accept: request.headers().accept || '*/*',
            'accept-encoding': 'identity',
          },
          // The capture proxy intentionally permits public subresources of
          // different media types; each response is still size bounded.
          allowedContentTypes: null,
          label: 'browser resource',
        })
        await route.fulfill({
          status: 200,
          headers: { 'content-type': result.contentType || 'application/octet-stream' },
          body: result.body,
        })
      } catch {
        await route.abort('blockedbyclient')
      }
    })
    if (typeof context.routeWebSocket === 'function') {
      await context.routeWebSocket(/.*/, (webSocket) => webSocket.close())
    }
    const page = await context.newPage()
    page.setDefaultTimeout(timeoutMs)
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    checkAborted(signal)
    // Allow client-rendered text and images to settle without waiting forever
    // for analytics or long-lived network requests.
    await page.waitForTimeout(750)
    checkAborted(signal)
    const outputPath = path.join(directory, 'browser-capture.png')
    await page.screenshot({ path: outputPath, type: 'png', fullPage: false })
    const stats = await fs.stat(outputPath)
    if (!stats.size) throw new Error('Chromium produced an empty screenshot')
    return { path: outputPath, url: page.url(), width, height }
  } finally {
    await context?.close().catch(() => {})
    await browser.close().catch(() => {})
  }
}
