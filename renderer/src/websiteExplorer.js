import fs from 'node:fs/promises'
import path from 'node:path'
import { launchChromium } from './browserCapture.js'
import { fetchPublicBuffer, resolvePublicUrl } from './safety.js'

const MAX_RESOURCE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_RESOURCE_BYTES = 48 * 1024 * 1024
const MAX_RESOURCE_REQUESTS = 160
const DEFAULTS = { maxPages: 6, maxDepth: 2, timeoutMs: 12_000, maxDurationMs: 55_000 }

function checkAborted(signal) {
  if (signal?.aborted) {
    const error = new Error('Website exploration was canceled')
    error.name = 'AbortError'
    throw error
  }
}
function bounded(value, fallback, min, max) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.floor(number))) : fallback
}
function safeOrigin(value) {
  const parsed = new URL(value)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Only public HTTP(S) website URLs are supported')
  }
  return parsed.origin
}
function screenshotName(index) {
  return `page-${String(index + 1).padStart(2, '0')}.png`
}

/**
 * Bounded public-site exploration. Follows same-origin links and records
 * visible controls/forms, but never submits forms or activates state-changing
 * controls. The caller must obtain explicit authorization before invocation.
 */
export async function explorePublicWebsite(inputUrl, {
  directory, signal, maxPages = DEFAULTS.maxPages, maxDepth = DEFAULTS.maxDepth,
  timeoutMs = DEFAULTS.timeoutMs, maxDurationMs = DEFAULTS.maxDurationMs,
  width = 1365, height = 900, allowedOrigins = null,
  browserLauncher = launchChromium, fetchBuffer = fetchPublicBuffer,
  lookupFn, now = () => Date.now(),
} = {}) {
  if (!directory) throw new Error('An exploration output directory is required')
  checkAborted(signal)
  const initial = await resolvePublicUrl(inputUrl, { lookupFn })
  const startUrl = initial.parsed.toString()
  const allowed = new Set([initial.parsed.origin])
  if (allowedOrigins != null && !Array.isArray(allowedOrigins)) throw new Error('Allowed origins must be an array')
  for (const value of allowedOrigins || []) allowed.add(safeOrigin(value))
  const limits = {
    maxPages: bounded(maxPages, DEFAULTS.maxPages, 1, 12),
    maxDepth: bounded(maxDepth, DEFAULTS.maxDepth, 0, 3),
    timeoutMs: bounded(timeoutMs, DEFAULTS.timeoutMs, 1_000, 20_000),
    maxDurationMs: bounded(maxDurationMs, DEFAULTS.maxDurationMs, 5_000, 60_000),
    width: bounded(width, 1365, 480, 1920),
    height: bounded(height, 900, 600, 1600),
  }
  const startedAt = now()
  await fs.mkdir(directory, { recursive: true })
  const browser = await browserLauncher()
  let context
  const pages = []
  const errors = []
  const visited = new Set()
  const queue = [{ url: startUrl, depth: 0 }]
  let resourceRequests = 0
  let totalResourceBytes = 0

  try {
    context = await browser.newContext({
      viewport: { width: limits.width, height: limits.height }, deviceScaleFactor: 1,
      serviceWorkers: 'block', acceptDownloads: false, bypassCSP: false,
      userAgent: 'INSTANTIA-Authorized-Explorer/1.0',
    })
    context.setDefaultTimeout?.(limits.timeoutMs)
    await context.route('**/*', async (route) => {
      const request = route.request()
      const requestUrl = request.url()
      resourceRequests += 1
      if (resourceRequests > MAX_RESOURCE_REQUESTS) return route.abort('blockedbyclient')
      if (!/^https?:\/\//i.test(requestUrl)) {
        if (/^(data|blob|about):/i.test(requestUrl)) return route.continue()
        return route.abort('blockedbyclient')
      }
      if (!['GET', 'HEAD'].includes(request.method()) || signal?.aborted) {
        return route.abort('blockedbyclient')
      }
      let parsed
      try { parsed = new URL(requestUrl) } catch { return route.abort('blockedbyclient') }
      if (!allowed.has(parsed.origin)) return route.abort('blockedbyclient')
      try {
        const result = await fetchBuffer(requestUrl, null, {
          maxBytes: MAX_RESOURCE_BYTES, timeoutMs: limits.timeoutMs, lookupFn,
          allowedContentTypes: null, label: 'website resource',
          allowRedirect: (nextUrl) => {
            try { return allowed.has(new URL(nextUrl).origin) } catch { return false }
          },
          headers: {
            'user-agent': request.headers()['user-agent'] || 'INSTANTIA-Authorized-Explorer/1.0',
            accept: request.headers().accept || '*/*',
            'accept-encoding': 'identity',
          },
        })
        if (!allowed.has(new URL(result.finalUrl).origin)) throw new Error('Cross-origin redirect blocked')
        totalResourceBytes += result.body.byteLength
        if (totalResourceBytes > MAX_TOTAL_RESOURCE_BYTES) throw new Error('Exploration resource budget exceeded')
        await route.fulfill({
          status: 200,
          headers: { 'content-type': result.contentType || 'application/octet-stream' },
          body: request.method() === 'HEAD' ? Buffer.alloc(0) : result.body,
        })
      } catch {
        await route.abort('blockedbyclient')
      }
    })
    context.on('page', async (popup) => {
      // A context-created exploration page has no opener; close only popups.
      try { if (await popup.opener()) await popup.close() } catch { /* Ignore popup cleanup errors. */ }
    })

    while (queue.length && pages.length < limits.maxPages) {
      checkAborted(signal)
      if (now() - startedAt >= limits.maxDurationMs) {
        errors.push({ type: 'limit', message: 'Exploration time budget reached' })
        break
      }
      const next = queue.shift()
      let normalized
      try {
        const parsed = new URL(next.url)
        parsed.hash = ''
        normalized = parsed.toString()
        if (!allowed.has(parsed.origin)) continue
      } catch { continue }
      if (visited.has(normalized)) continue
      visited.add(normalized)

      const page = await context.newPage()
      page.setDefaultTimeout(limits.timeoutMs)
      const pageErrors = []
      page.on('pageerror', (error) => pageErrors.push(String(error?.message || 'Page script error').slice(0, 300)))
      page.on('crash', () => pageErrors.push('Page crashed'))
      page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}))
      try {
        await page.goto(normalized, { waitUntil: 'domcontentloaded', timeout: limits.timeoutMs })
        checkAborted(signal)
        await page.waitForTimeout(500)
        checkAborted(signal)
        const observed = await page.evaluate(({ maxTextChars, maxLinks }) => {
          const visible = (element) => {
            const style = getComputedStyle(element)
            const rect = element.getBoundingClientRect()
            return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0
          }
          const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim()
          const links = [...document.querySelectorAll('a[href]')].filter(visible).map((anchor) => ({
            text: clean(anchor.innerText || anchor.getAttribute('aria-label') || anchor.title).slice(0, 180),
            href: anchor.href,
          })).filter((link) => link.href && link.text).slice(0, maxLinks)
          const controls = [...document.querySelectorAll('button,input,select,textarea,[role="button"],[role="tab"]')]
            .filter(visible).slice(0, 100).map((element) => ({
              tag: element.tagName.toLowerCase(),
              type: element.getAttribute('type') || '',
              role: element.getAttribute('role') || '',
              label: clean(element.innerText || element.getAttribute('aria-label')
                || element.labels?.[0]?.innerText || element.getAttribute('placeholder')
                || element.getAttribute('title')).slice(0, 180),
              disabled: Boolean(element.disabled),
            }))
          const forms = [...document.forms].slice(0, 20).map((form) => ({
            method: (form.method || 'get').toLowerCase(),
            action: form.action || location.href,
            fields: [...form.elements].filter((field) => field.name).slice(0, 30).map((field) => ({
              name: field.name.slice(0, 100),
              type: (field.type || field.tagName).toLowerCase(),
              required: Boolean(field.required),
            })),
          }))
          const images = [...document.images].filter((image) => visible(image) && image.complete)
            .map((image) => ({ src: image.currentSrc || image.src, alt: clean(image.alt).slice(0, 180) }))
            .filter((image) => {
              try { return new URL(image.src).origin === location.origin } catch { return false }
            }).slice(0, 30)
          return {
            url: location.href, title: clean(document.title).slice(0, 300),
            description: clean(document.querySelector('meta[name="description"]')?.content).slice(0, 500),
            headings: [...document.querySelectorAll('h1,h2,h3')].filter(visible)
              .map((item) => clean(item.innerText).slice(0, 220)).filter(Boolean).slice(0, 60),
            text: clean(document.body?.innerText).slice(0, maxTextChars),
            links, controls, forms, images,
          }
        }, { maxTextChars: 8_000, maxLinks: 40 })

        const screenshotPath = path.join(directory, screenshotName(pages.length))
        await page.screenshot({ path: screenshotPath, type: 'png', fullPage: false, animations: 'disabled' })
        const currentUrl = page.url()
        pages.push({
          index: pages.length, depth: next.depth, url: currentUrl,
          title: observed.title, description: observed.description,
          headings: observed.headings, text: observed.text,
          links: observed.links, controls: observed.controls, forms: observed.forms, images: observed.images,
          screenshotPath, errors: pageErrors,
        })
        for (const message of pageErrors) errors.push({ type: 'page', url: currentUrl, message })
        if (next.depth < limits.maxDepth) {
          for (const link of observed.links) {
            try {
              const target = new URL(link.href, currentUrl)
              target.hash = ''
              if (allowed.has(target.origin) && ['http:', 'https:'].includes(target.protocol)) {
                const candidate = target.toString()
                if (!visited.has(candidate)) queue.push({ url: candidate, depth: next.depth + 1 })
              }
            } catch { /* Ignore malformed links. */ }
          }
        }
      } catch (error) {
        errors.push({
          type: 'navigation', url: normalized,
          message: (error instanceof Error ? error.message : 'Page exploration failed').slice(0, 400),
        })
      } finally {
        await page.close().catch(() => {})
      }
    }
  } finally {
    await context?.close().catch(() => {})
    await browser.close().catch(() => {})
  }

  return {
    sourceUrl: startUrl, allowedOrigins: [...allowed], pages,
    pageCount: pages.length, visitedUrls: [...visited], errors, limits,
    durationMs: Math.max(0, now() - startedAt),
    resourceRequests, totalResourceBytes,
    coverage: pages.length >= limits.maxPages ? 'page-limit-reached' : queue.length ? 'partial' : 'completed',
    safety: {
      authenticated: false, submittedForms: false, clickedDestructiveControls: false,
      methodsAllowed: ['GET', 'HEAD'],
      note: 'Public pages only; controls and forms are recorded but not activated or submitted.',
    },
  }
}
