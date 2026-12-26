import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { launchChromium } from './browserCapture.js'
import { fetchPublicBuffer, resolvePublicUrl } from './safety.js'
import {
  assertExplorerAuthorized,
  explorerViewport,
  originAllowed,
} from './explorerPolicy.js'
import { buildWebsiteIntelligence } from './websiteIntelligence.js'
import { buildPlanFromWebsiteExploration } from './plan.js'

const MAX_RESOURCE_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024
const MAX_RESOURCE_REQUESTS = 250
const PAGE_TIMEOUT_MS = 20_000

function abortError() {
  const error = new Error('Website exploration was canceled')
  error.name = 'AbortError'
  return error
}

function checkAborted(signal) {
  if (signal?.aborted) throw abortError()
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.floor(parsed))) : fallback
}

/** Keep query strings and fragments out of durable reports and discovery. */
export function safeUrl(value, base, allowedOrigins) {
  try {
    const url = new URL(value, base)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    if (!originAllowed(url, allowedOrigins)) return null
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return null
  }
}

export async function readPage(page, allowedOrigins, includeImages) {
  return page.evaluate(({ origins, imagesEnabled }) => {
    const clean = (value, max = 300) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
    const safe = (value) => {
      try {
        const url = new URL(value, location.href)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
        if (!origins.includes(url.origin.toLowerCase())) return null
        url.search = ''
        url.hash = ''
        return url.toString()
      } catch { return null }
    }
    const hex = (value) => {
      const match = String(value || '').match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/)
      if (!match) return null
      return `#${match.slice(1).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`
    }
    const body = document.body
    const textParts = []
    let textLength = 0
    if (body) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node && textLength < 4000) {
        const parent = node.parentElement
        if (!parent?.closest('input, textarea, select, script, style, noscript')) {
          const value = String(node.nodeValue || '')
          textParts.push(value)
          textLength += value.length
        }
        node = walker.nextNode()
      }
    }
    const links = Array.from(document.querySelectorAll('a[href]')).slice(0, 100).map((anchor) => safe(anchor.href)).filter(Boolean)
    const images = imagesEnabled
      ? Array.from(document.querySelectorAll('img[src]')).slice(0, 30).map((image) => safe(image.src)).filter(Boolean)
      : []
    const controls = Array.from(document.querySelectorAll('button, input, select, textarea')).slice(0, 80).map((element) => ({
      tag: element.tagName.toLowerCase(),
      type: clean(element.getAttribute('type') || '', 40),
      name: clean(element.getAttribute('name') || '', 100),
      label: clean(element.getAttribute('aria-label') || element.textContent || element.getAttribute('placeholder') || '', 160),
    }))
    const forms = Array.from(document.querySelectorAll('form')).slice(0, 20).map((form) => ({
      action: safe(form.getAttribute('action') || location.href),
      method: clean((form.getAttribute('method') || 'get').toUpperCase(), 10),
      fields: Array.from(form.querySelectorAll('input, textarea, select')).slice(0, 30).map((field) => ({
        name: clean(field.getAttribute('name') || '', 100),
        type: clean(field.getAttribute('type') || field.tagName.toLowerCase(), 40),
      })),
    }))
    const colors = body ? [getComputedStyle(body).color, getComputedStyle(body).backgroundColor]
      .map(hex).filter(Boolean).slice(0, 4) : []
    return {
      title: clean(document.title, 200),
      description: clean(document.querySelector('meta[name="description"]')?.content, 700),
      headings: Array.from(document.querySelectorAll('h1, h2, h3')).slice(0, 40).map((heading) => clean(heading.textContent, 240)).filter(Boolean),
      // The bounded tree walk skips form fields and scripts entirely.
      text: clean(textParts.join(' '), 4000),
      links: [...new Set(links)].slice(0, 80),
      images: [...new Set(images)].slice(0, 20),
      controls,
      forms,
      colors,
    }
  }, { origins: allowedOrigins, imagesEnabled: includeImages })
}

/**
 * Explore a bounded public site. New read-only jobs derive their origin from
 * the requested URL; legacy jobs may carry an explicit origin boundary. Every
 * browser request is fetched by the bounded Node transport and forms are never sent.
 */
export async function runWebsiteExplorer(job, {
  store = null,
  signal,
  shouldCancel,
  onProgress,
  launch = launchChromium,
  fetchBuffer = fetchPublicBuffer,
  lookupFn,
  directory: providedDirectory,
  cleanup = true,
} = {}) {
  if (!job?.url || !job?.input) throw new Error('Invalid explorer job')
  const input = job.input
  const allowedOrigins = job.authorizedOrigins
  assertExplorerAuthorized(job.url, allowedOrigins)
  const maxPages = boundedInteger(input.maxPages, 3, 1, 5)
  const maxDepth = boundedInteger(input.maxDepth, 1, 0, 2)
  const viewport = explorerViewport(input.viewport || 'desktop')
  const includeImages = input.includeImages !== false
  const reportSourceUrl = safeUrl(job.url, job.url, allowedOrigins) || new URL(job.url).origin
  const checkCancelled = async () => {
    checkAborted(signal)
    if (await shouldCancel?.()) throw abortError()
  }
  const reportProgress = async (stage, progress) => onProgress?.({ stage, progress })

  // Resolve and validate the starting destination before launching Chromium.
  await resolvePublicUrl(job.url, { lookupFn })
  const directory = providedDirectory || await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-explorer-'))
  let browser
  let context
  const pages = []
  const failures = []
  const visited = new Set([job.url])
  const queue = [{ url: job.url, depth: 0 }]

  try {
    await fs.mkdir(directory, { recursive: true })
    await checkCancelled()
    await reportProgress('exploring', 5)
    browser = await launch()
    context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
      userAgent: 'URL2VIDEO-read-only-explorer/1.0',
      serviceWorkers: 'block',
    })
    let downloadedBytes = 0
    let resourceRequests = 0
    await context.route('**/*', async (route) => {
      const request = route.request()
      const method = request.method()
      const requestUrl = request.url()
      if (!['GET', 'HEAD'].includes(method) || signal?.aborted) {
        await route.abort('blockedbyclient')
        return
      }
      if (!/^https?:\/\//i.test(requestUrl)) {
        if (/^(data|blob|about):/i.test(requestUrl)) await route.continue()
        else await route.abort('blockedbyclient')
        return
      }
      if (!originAllowed(requestUrl, allowedOrigins)) {
        await route.abort('blockedbyclient')
        return
      }
      resourceRequests += 1
      if (resourceRequests > MAX_RESOURCE_REQUESTS) {
        await route.abort('blockedbyclient')
        return
      }
      try {
        const result = await fetchBuffer(requestUrl, null, {
          maxBytes: MAX_RESOURCE_BYTES,
          timeoutMs: PAGE_TIMEOUT_MS,
          lookupFn,
          headers: {
            'user-agent': 'URL2VIDEO-read-only-explorer/1.0',
            accept: request.headers().accept || '*/*',
            'accept-encoding': 'identity',
          },
          allowedContentTypes: null,
          allowedOrigins,
          followRedirects: false,
          method,
          label: 'explorer resource',
        })
        downloadedBytes += result.body?.byteLength || 0
        if (downloadedBytes > MAX_TOTAL_BYTES) throw new Error('Explorer resource budget exceeded')
        if (result.statusCode >= 300 && result.statusCode < 400) {
          let redirectUrl
          try { redirectUrl = new URL(result.redirectUrl, requestUrl) } catch {
            throw new Error('Explorer redirect has an invalid location')
          }
          if (!['http:', 'https:'].includes(redirectUrl.protocol) || !originAllowed(redirectUrl, allowedOrigins)) {
            throw new Error('Explorer redirect left the authorized origin allowlist')
          }
          await route.fulfill({
            status: result.statusCode,
            headers: { location: redirectUrl.toString(), 'content-type': result.contentType || 'text/plain' },
            body: '',
          })
          return
        }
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

    while (queue.length && pages.length < maxPages) {
      await checkCancelled()
      const next = queue.shift()
      const page = await context.newPage()
      page.setDefaultTimeout(PAGE_TIMEOUT_MS)
      const pageErrors = []
      page.on('pageerror', (error) => {
        if (pageErrors.length < 10) pageErrors.push(String(error.message || error).slice(0, 500))
      })
      try {
        await page.goto(next.url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
        await checkCancelled()
        await page.waitForTimeout(250)
        const finalUrl = safeUrl(page.url(), next.url, allowedOrigins)
        if (!finalUrl) throw new Error('Explorer navigation left the authorized origin')
        const observed = await readPage(page, allowedOrigins, includeImages)
        const pageId = `page-${pages.length + 1}`
        const screenshotPath = path.join(directory, `${pageId}.png`)
        await page.screenshot({ path: screenshotPath, type: 'png', fullPage: false })
        if ((await fs.stat(screenshotPath)).size > MAX_SCREENSHOT_BYTES) {
          throw new Error('Explorer screenshot exceeded the size budget')
        }
        let screenshot = null
        if (store && typeof store.saveExplorerScreenshot === 'function') {
          const saved = await store.saveExplorerScreenshot(job.id, pageId, screenshotPath)
          screenshot = { url: saved.url, size: saved.size }
        }
        const pageReport = {
          id: pageId,
          url: finalUrl,
          requestedUrl: safeUrl(next.url, job.url, allowedOrigins) || finalUrl,
          depth: next.depth,
          ...observed,
          screenshot,
          errors: pageErrors,
        }
        pages.push(pageReport)
        await reportProgress('exploring', 5 + Math.round((pages.length / maxPages) * 80))

        if (next.depth < maxDepth) {
          for (const link of observed.links) {
            if (pages.length + queue.length >= maxPages) break
            const destination = safeUrl(link, finalUrl, allowedOrigins)
            if (!destination || visited.has(destination)) continue
            visited.add(destination)
            queue.push({ url: destination, depth: next.depth + 1 })
          }
        }
      } catch (error) {
        if (signal?.aborted) throw abortError()
        if (!pages.length) throw error
        failures.push({
          url: safeUrl(next.url, job.url, allowedOrigins) || 'authorized page',
          error: String(error.message || error).slice(0, 500),
        })
      } finally {
        await page.close().catch(() => {})
      }
    }
    if (!pages.length) throw new Error('The authorized website could not be loaded')
    await checkCancelled()
    const intelligence = buildWebsiteIntelligence(pages)
    const plan = buildPlanFromWebsiteExploration({ pages, intelligence }, {
      template: 'cinematic', aspect: input.aspect || '16:9', durationSec: 18,
    })
    return {
      mode: 'read-only',
      sourceUrl: reportSourceUrl,
      pages,
      failures,
      intelligence,
      plan,
      formSubmissions: 0,
      warnings: [
        ...failures.map((failure) => `Could not explore ${failure.url}: ${failure.error}`),
        'Forms and controls were recorded but not submitted. Authentication and OTP exploration require a separate authorized increment.',
      ],
    }
  } finally {
    await context?.close().catch(() => {})
    await browser?.close().catch(() => {})
    if (cleanup) await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}
