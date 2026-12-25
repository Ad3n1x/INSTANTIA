import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { launchChromium } from './browserCapture.js'
import { fetchPublicBuffer, resolvePublicUrl } from './safety.js'
import {
  assertExplorerAuthorized,
  explorerViewport,
  originAllowed,
} from './explorerPolicy.js'
import {
  parseQuickCartJourneyInput,
  quickCartPublicPath,
  quickCartRequestAllowed,
} from './quickCartPolicy.js'
import { readPage, safeUrl } from './websiteExplorer.js'
import { buildWebsiteIntelligence } from './websiteIntelligence.js'
import { buildPlanFromWebsiteExploration } from './plan.js'

const PAGE_TIMEOUT_MS = 30_000
const MAX_RESOURCE_BYTES = 4 * 1024 * 1024
const MAX_API_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_RESOURCE_REQUESTS = 250
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024
const SENSITIVE_KEY = /(?:password|passwd|otp|token|secret|authorization|cookie|credential)/i

function journeyError(message, code = 'QUICKCART_JOURNEY_FAILED') {
  const error = new Error(message)
  error.code = code
  return error
}

function abortError() {
  const error = journeyError('QuickCart journey was canceled', 'QUICKCART_CANCELED')
  error.name = 'AbortError'
  return error
}

function checkAborted(signal) {
  if (signal?.aborted) throw abortError()
}

function boundedText(value, max = 240) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function redact(value, key = '') {
  if (SENSITIVE_KEY.test(key)) return '[redacted]'
  if (Array.isArray(value)) return value.map((item) => redact(item, key))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [childKey, redact(childValue, childKey)]))
  }
  if (typeof value === 'string') {
    return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted email]')
  }
  return value
}

function responseHeaders(result) {
  const headers = {}
  const allowed = [
    'content-type', 'access-control-allow-origin', 'access-control-allow-credentials',
    'access-control-expose-headers', 'cache-control', 'set-cookie',
  ]
  for (const name of allowed) {
    const value = result.headers?.[name] ?? result.headers?.[name.toLowerCase()]
    if (value !== undefined) headers[name] = Array.isArray(value) ? value.join('; ') : String(value)
  }
  if (result.redirectUrl) headers.location = result.redirectUrl
  return headers
}

function requestHeaders(request, isApi) {
  const incoming = request.headers()
  const headers = {
    'user-agent': incoming['user-agent'] || 'URL2VIDEO-quickcart-journey/1.0',
    accept: incoming.accept || '*/*',
    'accept-encoding': 'identity',
  }
  if (isApi) {
    for (const name of ['authorization', 'content-type', 'origin', 'x-store-id', 'cookie']) {
      if (incoming[name]) headers[name] = incoming[name]
    }
  }
  return headers
}

async function fill(page, label, value) {
  const field = page.getByLabel(label, { exact: true })
  await field.waitFor({ state: 'visible', timeout: PAGE_TIMEOUT_MS })
  await field.fill(value)
}

async function click(page, name, scope = null) {
  const button = (scope || page).getByRole('button', { name, exact: true })
  await button.waitFor({ state: 'visible', timeout: PAGE_TIMEOUT_MS })
  await button.click()
}

async function waitForSellerWorkspace(page) {
  await page.waitForFunction(() => location.pathname.startsWith('/app/')
    || document.body.innerText.includes('Create your first store.'), null, { timeout: PAGE_TIMEOUT_MS })
}

async function signOut(page) {
  const account = page.getByRole('button', { name: 'Account', exact: true })
  if (await account.count()) {
    await account.click()
    const menuSignOut = page.locator('.account-menu').getByRole('button', { name: 'Sign out', exact: true })
    if (await menuSignOut.count()) {
      await menuSignOut.click()
      return
    }
  }
  const directSignOut = page.getByRole('button', { name: 'Sign out', exact: true })
  await directSignOut.waitFor({ state: 'visible', timeout: PAGE_TIMEOUT_MS })
  await directSignOut.click()
}

async function fillPhone(page, phone) {
  const normalized = String(phone || '').replace(/[\s()-]/g, '')
  const code = normalized.startsWith('+234') ? '+234'
    : normalized.startsWith('+1') ? '+1' : '+234'
  const local = normalized.startsWith(code) ? normalized.slice(code.length) : normalized.replace(/\D/g, '').slice(-10)
  const country = page.getByLabel('Country calling code', { exact: true })
  if (await country.count()) await country.selectOption(code)
  await fill(page, 'Local phone number', local)
}

async function capture(page, id, {
  directory, store, job, allowedOrigins, persist = true,
}) {
  const url = safeUrl(page.url(), job.url, allowedOrigins) || `${new URL(job.url).origin}/`
  // Authentication and seller-dashboard screens can contain account, order, or
  // customer data. Keep only a minimal step record and never persist their
  // pixels or extracted text in durable/public artifacts.
  if (!persist) return { id, url, requestedUrl: url, private: true, errors: [] }
  const filePath = path.join(directory, `${id}.png`)
  await page.screenshot({ path: filePath, type: 'png', fullPage: false })
  const stat = await fs.stat(filePath)
  if (!stat.size || stat.size > MAX_SCREENSHOT_BYTES) throw journeyError('Journey screenshot exceeded the size budget')
  let screenshot = null
  if (store && typeof store.saveExplorerScreenshot === 'function') {
    const saved = await store.saveExplorerScreenshot(job.id, id, filePath)
    screenshot = { url: saved.url, size: saved.size }
  }
  const observed = await readPage(page, allowedOrigins, true)
  return redact({
    id, url, requestedUrl: url, ...observed, screenshot, errors: [],
  })
}

function credentialsFrom(options) {
  const supplied = options.credentials || {}
  const email = supplied.email || process.env.QUICKCART_TEST_EMAIL
  const password = supplied.password || process.env.QUICKCART_TEST_PASSWORD
  if (!email || !password) {
    throw journeyError('QuickCart test credentials are not configured; use a dedicated test account through the environment.', 'QUICKCART_CREDENTIALS_REQUIRED')
  }
  return {
    email: String(email).trim().toLowerCase(),
    password: String(password),
    name: String(supplied.name || process.env.QUICKCART_TEST_NAME || 'QuickCart Explorer Test').slice(0, 60),
    phone: String(supplied.phone || process.env.QUICKCART_TEST_PHONE || '').slice(0, 20),
  }
}

function parseOtpOutput(raw, email) {
  let value = String(raw || '').trim()
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (parsed.email && String(parsed.email).toLowerCase() !== String(email || '').toLowerCase()) {
        throw journeyError('The OTP belongs to a different account', 'QUICKCART_OTP_MISMATCH')
      }
      value = String(parsed.otp || '')
    }
  } catch (error) {
    if (error?.code === 'QUICKCART_OTP_MISMATCH') throw error
    // A plain six-digit code is not JSON; it is handled below.
  }
  return /^\d{6}$/.test(value) ? value : null
}

/** Read a one-time code from a mounted file without putting it in job state. */
export function createOtpFileProvider(filePath, { timeoutMs = 120_000, intervalMs = 1000 } = {}) {
  return async ({ email } = {}) => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      try {
        const raw = await fs.readFile(filePath, 'utf8')
        const value = parseOtpOutput(raw, email)
        if (value) return value
      } catch (error) {
        if (error?.code === 'QUICKCART_OTP_MISMATCH') throw error
        if (error?.code !== 'ENOENT') throw error
      }
      if (Date.now() >= deadline) throw journeyError('Timed out waiting for the QuickCart verification code', 'QUICKCART_OTP_TIMEOUT')
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  }
}

const execFileAsync = promisify(execFile)

/**
 * Run a trusted local executable to obtain one OTP. No shell is used and the
 * output is captured in memory only; failures never include stdout or stderr.
 */
export function createOtpCommandProvider(command, args = [], { timeoutMs = 120_000 } = {}) {
  if (typeof command !== 'string' || !command.trim() || !Array.isArray(args)
    || args.some((argument) => typeof argument !== 'string')) {
    throw journeyError('Invalid local OTP provider configuration', 'QUICKCART_OTP_PROVIDER_INVALID')
  }
  return async ({ email } = {}) => {
    let output
    try {
      const result = await execFileAsync(command, args, {
        timeout: timeoutMs, maxBuffer: 4096, windowsHide: true, shell: false,
      })
      output = result.stdout
    } catch {
      throw journeyError('The local OTP provider failed or timed out', 'QUICKCART_OTP_PROVIDER_FAILED')
    }
    const value = parseOtpOutput(output, email)
    if (!value) throw journeyError('The local OTP provider returned an invalid verification code', 'QUICKCART_INVALID_OTP')
    return value
  }
}

function otpProviderFromEnvironment() {
  const file = process.env.QUICKCART_OTP_FILE
  const command = process.env.QUICKCART_OTP_COMMAND
  if (file && command) {
    throw journeyError('Configure only one QuickCart OTP provider', 'QUICKCART_OTP_PROVIDER_INVALID')
  }
  if (file) return createOtpFileProvider(file)
  if (!command) return null
  let args = []
  if (process.env.QUICKCART_OTP_ARGS) {
    try { args = JSON.parse(process.env.QUICKCART_OTP_ARGS) } catch {
      throw journeyError('QUICKCART_OTP_ARGS must be a JSON string array', 'QUICKCART_OTP_PROVIDER_INVALID')
    }
  }
  return createOtpCommandProvider(command, args)
}

/**
 * Run the explicit QuickCart seller journey in an isolated Chromium context.
 * Only the policy-approved auth/store/product writes are forwarded; orders,
 * payments, deletion, settings, and arbitrary API mutations are blocked.
 */
export async function runQuickCartJourney(job, {
  store = null,
  signal,
  shouldCancel,
  onProgress,
  credentials: suppliedCredentials,
  otpProvider,
  launch = launchChromium,
  fetchBuffer = fetchPublicBuffer,
  lookupFn,
  directory: providedDirectory,
  cleanup = true,
  publicReport = null,
} = {}) {
  if (!job?.url || !job?.input || !Array.isArray(job?.authorizedOrigins)) throw journeyError('Invalid QuickCart journey job', 'QUICKCART_INVALID_JOB')
  if (job.input.mode !== 'quickcart-seller') throw journeyError('Authenticated journey mode was not explicitly selected', 'QUICKCART_MODE_REQUIRED')
  let target
  try { target = new URL(job.url) } catch {
    throw journeyError('Invalid QuickCart starting URL', 'QUICKCART_INVALID_URL')
  }
  if (!quickCartPublicPath(target.pathname)) throw journeyError('The QuickCart starting path is not allowed', 'QUICKCART_PATH_NOT_ALLOWED')
  const input = parseQuickCartJourneyInput(job.input)
  assertExplorerAuthorized(job.url, job.authorizedOrigins)
  assertExplorerAuthorized(input.apiOrigin, job.authorizedOrigins)
  const allowedOrigins = [...new Set([...job.authorizedOrigins, input.apiOrigin])]
  const credentials = credentialsFrom({ credentials: suppliedCredentials })
  if (!credentials.phone) throw journeyError('A dedicated test phone number is required for seller sign-up', 'QUICKCART_PHONE_REQUIRED')
  if (!otpProvider) otpProvider = otpProviderFromEnvironment()
  // Do not create an account until a secure one-time-code provider is already
  // configured. Otherwise the sign-up mutation could succeed with no way to
  // complete verification.
  if (typeof otpProvider !== 'function') {
    throw journeyError('QuickCart OTP provider is not configured; configure a local provider or mounted one-time-code file before sign-up.', 'QUICKCART_OTP_PROVIDER_REQUIRED')
  }
  const viewport = explorerViewport(job.input.viewport || 'desktop')
  const runId = randomUUID().slice(0, 8)
  const storeName = input.storeName === 'QuickCart Explorer Test' ? `${input.storeName} ${runId}` : input.storeName
  const storeSlug = input.storeSlug || `explorer-test-${runId}`
  const productName = input.productName === 'Explorer Test Product' ? `${input.productName} ${runId}` : input.productName
  const directory = providedDirectory || await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-quickcart-'))
  const pages = []
  const steps = []
  const failures = [...(publicReport?.failures || [])]
  let formSubmissions = 0
  let browser
  let context
  const checkCancelled = async () => {
    checkAborted(signal)
    if (await shouldCancel?.()) throw abortError()
  }
  const progress = async (stage, value) => onProgress?.({ stage, progress: value })
  const go = async (page, pathname) => {
    await checkCancelled()
    await page.goto(new URL(pathname, target.origin).toString(), { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
    await page.waitForTimeout(350)
    await checkCancelled()
  }
  const captureStep = async (page, id, { persist = true } = {}) => {
    const pageReport = await capture(page, id, { directory, store, job, allowedOrigins, persist })
    pages.push(pageReport)
    return pageReport
  }

  try {
    await fs.mkdir(directory, { recursive: true })
    await resolvePublicUrl(job.url, { lookupFn })
    await resolvePublicUrl(input.apiOrigin, { lookupFn })
    await checkCancelled()
    await progress('quickcart_auth', 5)
    browser = await launch()
    context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
      userAgent: 'URL2VIDEO-quickcart-journey/1.0',
      serviceWorkers: 'block',
    })
    let downloadedBytes = 0
    let resourceRequests = 0
    await context.route('**/*', async (route) => {
      const request = route.request()
      const requestUrl = request.url()
      const method = request.method().toUpperCase()
      if (!/^https?:\/\//i.test(requestUrl)) {
        if (/^(data|blob|about):/i.test(requestUrl)) await route.continue()
        else await route.abort('blockedbyclient')
        return
      }
      if (signal?.aborted || !originAllowed(requestUrl, allowedOrigins)) {
        await route.abort('blockedbyclient')
        return
      }
      let parsed
      try { parsed = new URL(requestUrl) } catch {
        await route.abort('blockedbyclient')
        return
      }
      const isApi = parsed.origin.toLowerCase() === input.apiOrigin
      const resourceType = typeof request.resourceType === 'function' ? request.resourceType() : ''
      const isTargetDocument = parsed.origin.toLowerCase() === target.origin.toLowerCase()
        && resourceType === 'document'
      if (isTargetDocument && !quickCartPublicPath(parsed.pathname)) {
        await route.abort('blockedbyclient')
        return
      }
      if (!quickCartRequestAllowed({ url: requestUrl, method, apiOrigin: input.apiOrigin, input })) {
        await route.abort('blockedbyclient')
        return
      }
      resourceRequests += 1
      if (resourceRequests > MAX_RESOURCE_REQUESTS) {
        await route.abort('blockedbyclient')
        return
      }
      try {
        const body = request.postData()
        if (body && Buffer.byteLength(body) > MAX_API_BYTES) throw journeyError('Journey request body is too large')
        const result = await fetchBuffer(requestUrl, null, {
          maxBytes: isApi ? MAX_API_BYTES : MAX_RESOURCE_BYTES,
          timeoutMs: PAGE_TIMEOUT_MS,
          lookupFn,
          headers: requestHeaders(request, isApi),
          allowedContentTypes: null,
          allowedOrigins,
          followRedirects: false,
          method,
          allowedMethods: [method],
          body: body || null,
          allowErrorStatuses: true,
          label: 'QuickCart journey resource',
        })
        downloadedBytes += result.body?.byteLength || 0
        if (downloadedBytes > MAX_TOTAL_BYTES) throw journeyError('QuickCart resource budget exceeded')
        if (result.statusCode >= 300 && result.statusCode < 400) {
          if (!['GET', 'HEAD'].includes(method) || !originAllowed(result.redirectUrl, allowedOrigins)) {
            throw journeyError('QuickCart redirect was blocked')
          }
        }
        await route.fulfill({
          status: result.statusCode,
          headers: responseHeaders(result),
          body: result.body || Buffer.alloc(0),
        })
      } catch {
        await route.abort('blockedbyclient')
      }
    })
    if (typeof context.routeWebSocket === 'function') await context.routeWebSocket(/.*/, (webSocket) => webSocket.close())
    const page = await context.newPage()
    page.setDefaultTimeout(PAGE_TIMEOUT_MS)

    // If no public report was supplied, retain a landing-page evidence frame.
    if (!publicReport?.pages?.length) {
      await go(page, '/')
      await captureStep(page, 'landing')
    }

    await progress('quickcart_signup', 12)
    await go(page, '/auth/signup')
    await captureStep(page, 'auth-signup', { persist: false })
    await fill(page, 'Full name', credentials.name)
    await fillPhone(page, credentials.phone)
    await fill(page, 'Email address', credentials.email)
    await fill(page, 'Password', credentials.password)
    await fill(page, 'Confirm password', credentials.password)
    await click(page, 'Create seller account')
    formSubmissions += 1
    steps.push('signup_submitted')
    await page.getByRole('heading', { name: 'Verify your email', exact: true }).waitFor({ timeout: PAGE_TIMEOUT_MS })
    const otp = await otpProvider({ email: credentials.email })
    if (!/^\d{6}$/.test(String(otp || ''))) throw journeyError('QuickCart returned an invalid verification code', 'QUICKCART_INVALID_OTP')
    await fill(page, 'Verification code', String(otp))
    await click(page, 'Verify email')
    formSubmissions += 1
    await waitForSellerWorkspace(page)
    steps.push('email_verified')
    await progress('quickcart_signin', 35)

    // Sign out through the UI, then perform a real password sign-in.
    await signOut(page)
    await go(page, '/auth/login')
    await captureStep(page, 'auth-signin', { persist: false })
    await fill(page, 'Email address', credentials.email)
    await fill(page, 'Password', credentials.password)
    await click(page, 'Sign in')
    formSubmissions += 1
    await waitForSellerWorkspace(page)
    steps.push('password_signed_in')

    let activeStoreSlug = storeSlug
    const emptyStore = await page.getByText('Create your first store.', { exact: false }).count()
    if (emptyStore && input.createStore) {
      await click(page, 'Create store')
      const dialog = page.getByRole('dialog')
      await dialog.waitFor({ state: 'visible', timeout: PAGE_TIMEOUT_MS })
      await fill(page, 'Store name', storeName)
      await fill(page, 'Store URL slug', storeSlug)
      await click(page, 'Create store', dialog)
      formSubmissions += 1
      await page.waitForFunction(() => !document.body.innerText.includes('Create your first store.'), null, { timeout: PAGE_TIMEOUT_MS })
      steps.push('test_store_created')
    } else if (emptyStore) {
      throw journeyError('QuickCart account has no store and test store creation is disabled', 'QUICKCART_STORE_REQUIRED')
    } else {
      steps.push('existing_store_reused')
      const slugLabel = page.locator('.store-switch small').first()
      if (await slugLabel.count()) {
        const label = await slugLabel.textContent()
        const match = String(label || '').match(/\/([a-z0-9-]+)/i)
        if (match) activeStoreSlug = match[1]
      }
    }
    await captureStep(page, 'seller-dashboard', { persist: false })

    if (input.createProduct) {
      await go(page, '/app/products')
      await page.getByRole('heading', { name: 'Products', exact: true }).waitFor({ timeout: PAGE_TIMEOUT_MS })
      await click(page, 'Add product')
      const dialog = page.getByRole('dialog')
      await dialog.waitFor({ state: 'visible', timeout: PAGE_TIMEOUT_MS })
      await fill(page, 'Product name', productName)
      await fill(page, 'Price (NGN)', String(input.productPrice))
      await fill(page, 'Stock', String(input.productStock))
      await fill(page, 'Description', input.productDescription)
      await click(page, 'Save product', dialog)
      formSubmissions += 1
      await page.getByText(productName, { exact: false }).first().waitFor({ timeout: PAGE_TIMEOUT_MS })
      steps.push('test_product_created')
      await captureStep(page, 'product-created', { persist: false })
    } else {
      steps.push('test_product_skipped')
    }

    // Open the created/reused public storefront without entering checkout.
    await go(page, '/app/overview')
    const storefrontButton = page.getByRole('button', { name: /View storefront|Open storefront/ }).first()
    if (await storefrontButton.count()) {
      await storefrontButton.click()
      await page.waitForURL(/\/store\//, { timeout: PAGE_TIMEOUT_MS })
    } else if (activeStoreSlug) {
      await go(page, `/store/${encodeURIComponent(activeStoreSlug)}`)
    } else {
      throw journeyError('Could not determine the QuickCart storefront URL', 'QUICKCART_STORE_URL_REQUIRED')
    }
    const storefrontUrl = safeUrl(page.url(), target.origin, allowedOrigins)
    const storefrontMatch = storefrontUrl?.match(/\/store\/([a-z0-9-]+)/i)
    if (storefrontMatch) activeStoreSlug = storefrontMatch[1]
    await captureStep(page, 'public-storefront')
    steps.push('storefront_explored')

    await go(page, '/marketplace')
    await captureStep(page, 'marketplace')
    steps.push('marketplace_explored')
    await checkCancelled()

    const allPages = [...(publicReport?.pages || []), ...pages].map((page) => redact(page))
    // Only public evidence can influence the storyboard. Private step metadata
    // remains in the report for auditability but is not rendered or published.
    const publicPages = allPages.filter((page) => !page.private)
    const intelligence = buildWebsiteIntelligence(publicPages)
    const report = {
      mode: 'authenticated',
      sourceUrl: safeUrl(target.origin, job.url, allowedOrigins) || target.origin,
      pages: allPages,
      failures,
      intelligence,
      plan: buildPlanFromWebsiteExploration({ pages: publicPages, intelligence }, {
        template: 'cinematic', aspect: input.aspect || '16:9', durationSec: input.durationSec,
      }),
      steps,
      formSubmissions,
      ordersCreated: 0,
      paymentsCreated: 0,
      storeSlug: activeStoreSlug,
      productName: input.createProduct ? productName : null,
      warnings: [
        ...(publicReport?.warnings || []),
        'Seller registration, OTP verification, password sign-in, and test store/product actions were performed only when the corresponding step completed.',
        'No checkout, order, payment, deletion, settings, or buyer-account action was performed.',
      ],
    }
    await progress('quickcart_complete', 95)
    return report
  } finally {
    await context?.close().catch(() => {})
    await browser?.close().catch(() => {})
    if (cleanup) await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}
