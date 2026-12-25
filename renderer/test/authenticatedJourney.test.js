import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createOtpCommandProvider,
  createOtpFileProvider,
  runQuickCartJourney,
} from '../src/authenticatedJourney.js'
import {
  createQuickCartFixture,
  runQuickCartFixtureJourney,
  QUICKCART_FIXTURE_API as API,
  QUICKCART_FIXTURE_TARGET as TARGET,
} from '../src/quickCartFixture.js'

test('local OTP providers validate account and never expose command output', async (t) => {
  const commandProvider = createOtpCommandProvider(process.execPath, [
    '-e', 'process.stdout.write(JSON.stringify({email:"seller@example.test",otp:"123456"}))',
  ])
  assert.equal(await commandProvider({ email: 'seller@example.test' }), '123456')
  const mismatch = createOtpCommandProvider(process.execPath, [
    '-e', 'process.stdout.write(JSON.stringify({email:"other@example.test",otp:"123456"}))',
  ])
  await assert.rejects(mismatch({ email: 'seller@example.test' }), (error) => error.code === 'QUICKCART_OTP_MISMATCH')
  const failing = createOtpCommandProvider(process.execPath, [
    '-e', 'process.stdout.write("do-not-expose-output"); process.stderr.write("do-not-expose-stderr"); process.exit(1)',
  ])
  await assert.rejects(failing({ email: 'seller@example.test' }), (error) => {
    assert.equal(error.code, 'QUICKCART_OTP_PROVIDER_FAILED')
    assert.ok(!error.message.includes('do-not-expose'))
    return true
  })
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-otp-provider-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'otp.json')
  await fs.writeFile(file, JSON.stringify({ email: 'seller@example.test', otp: '123456' }), { mode: 0o600 })
  const fileProvider = createOtpFileProvider(file, { timeoutMs: 100, intervalMs: 10 })
  assert.equal(await fileProvider({ email: 'seller@example.test' }), '123456')
})

test('QuickCart journey requires credentials and OTP delivery before launching a browser', async () => {
  const job = {
    id: 'quickcart-preflight-test', kind: 'explore', url: `${TARGET}/`,
    input: { mode: 'quickcart-seller', apiOrigin: API, createStore: true, createProduct: true, createVideo: false },
    authorizedOrigins: [TARGET, API],
  }
  let launches = 0
  let fetches = 0
  const options = {
    launch: async () => { launches += 1; throw new Error('must not launch') },
    fetchBuffer: async () => { fetches += 1; throw new Error('must not fetch') },
    credentials: { email: 'seller@example.test', password: 'Test-Password!42', phone: '+2348012345678' },
  }
  await assert.rejects(runQuickCartJourney(job, options), /OTP provider/)
  await assert.rejects(runQuickCartJourney(job, { ...options, credentials: { ...options.credentials, phone: '' }, otpProvider: async () => '123456' }), /phone number/)
  await assert.rejects(runQuickCartJourney({ ...job, input: { ...job.input, mode: 'read-only' } }, { ...options, otpProvider: async () => '123456' }), /mode/)
  assert.equal(launches, 0)
  assert.equal(fetches, 0)
})

test('QuickCart fixture transport never uses an external origin', async () => {
  const fixture = createQuickCartFixture()
  const response = await fixture.fetchBuffer('https://evil.example/', null, {})
  assert.equal(response.statusCode, 403)
  assert.deepEqual(fixture.requests, [{ origin: 'https://evil.example', pathname: '/', method: 'GET' }])
})

test('QuickCart fixture runs the complete journey without live credentials or OTP', { timeout: 90_000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-quickcart-fixture-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const credentials = { email: 'seller@example.test', password: 'Test-Password!42', name: 'Test Seller', phone: '+2348012345678' }
  try {
    const result = await runQuickCartFixtureJourney({
      outputDirectory: directory,
      credentials,
      otp: '123456',
      storeName: 'Explorer Test Store', storeSlug: 'explorer-test',
      productName: 'Explorer Test Product',
    })
    const { report, requests } = result
    assert.equal(report.mode, 'fixture')
    assert.equal(report.fixture, true)
    assert.equal(report.liveAccount, false)
    assert.equal(report.formSubmissions, 5)
    assert.equal(report.ordersCreated, 0)
    assert.equal(report.paymentsCreated, 0)
    assert.equal(result.state.verified, true)
    assert.equal(result.state.store.slug, 'explorer-test')
    assert.equal(result.state.products.length, 1)
    for (const step of ['signup_submitted', 'email_verified', 'password_signed_in', 'test_store_created', 'test_product_created', 'storefront_explored', 'marketplace_explored']) {
      assert.ok(report.steps.includes(step), step)
    }
    for (const pathname of ['/api/auth/signup', '/api/auth/verify-otp', '/api/auth/login', '/api/store', '/api/products']) {
      assert.ok(requests.some((request) => request.pathname === pathname && request.method === 'POST'), pathname)
    }
    assert.ok(!requests.some((request) => request.pathname.startsWith('/api/orders') && request.method !== 'GET'))
    assert.ok(!requests.some((request) => request.pathname.startsWith('/api/payments')))
    const serialized = JSON.stringify(result)
    assert.ok(!serialized.includes(credentials.email))
    assert.ok(!serialized.includes(credentials.password))
    assert.ok(!serialized.includes('123456'))
    assert.ok(!serialized.includes('fixture-token'))
    for (const id of ['auth-signup', 'auth-signin', 'seller-dashboard', 'product-created']) {
      const page = report.pages.find((item) => item.id === id)
      assert.equal(page.private, true)
      assert.equal(page.screenshot, undefined)
      assert.equal(page.text, undefined)
    }
    const screenshots = await fs.readdir(path.join(directory, 'screenshots'))
    assert.ok(screenshots.includes('landing.png'))
    assert.ok(screenshots.includes('public-storefront.png'))
    assert.ok(screenshots.includes('marketplace.png'))
    assert.ok(!screenshots.includes('auth-signup.png'))
    assert.ok(!screenshots.includes('seller-dashboard.png'))
    assert.equal(report.intelligence.audience, null)
    assert.deepEqual(JSON.parse(await fs.readFile(result.reportPath, 'utf8')), report)
  } catch (error) {
    if (String(error?.message).includes('Chromium could not be launched')) {
      t.skip(`Chromium runtime unavailable: ${error.message}`)
      return
    }
    throw error
  }
})
