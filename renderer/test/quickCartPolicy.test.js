import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseQuickCartJourneyInput,
  quickCartPublicPath,
  quickCartRequestAllowed,
} from '../src/quickCartPolicy.js'

const API = 'https://api.example.com'
const base = {
  apiOrigin: API,
  createStore: true,
  createProduct: true,
  createVideo: true,
}
const allowed = (url, method = 'POST', input = base) => quickCartRequestAllowed({ url, method, apiOrigin: API, input })

test('QuickCart journey input is bounded and normalized', () => {
  const value = parseQuickCartJourneyInput({
    apiOrigin: 'HTTPS://API.EXAMPLE.COM:443/some/path', createStore: true,
    createProduct: true, createVideo: false, storeName: '  Test   Store ',
    storeSlug: 'My Test Store!', productName: 'Test Product', productPrice: '12.5',
    productStock: 2, durationSec: 18,
  })
  assert.equal(value.apiOrigin, API)
  assert.equal(value.storeName, 'Test Store')
  assert.equal(value.storeSlug, 'my-test-store')
  assert.equal(value.productPrice, 12.5)
  assert.equal(value.createVideo, false)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, productPrice: -1 }), /productPrice/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, productStock: 1.5 }), /productStock/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, createStore: 'yes' }), /flags/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: 'https://user:pass@example.com' }), /origin/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, password: 'do-not-store' }), /not accepted/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, otp: '123456' }), /not accepted/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, storeName: 'Real Store' }), /clearly labeled/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, productName: 'Real Product' }), /clearly labeled/)
  assert.throws(() => parseQuickCartJourneyInput({ apiOrigin: API, storeSlug: 'real-store' }), /contain "test"/)
})

test('QuickCart policy permits only intentional auth and test writes', () => {
  for (const path of ['/api/auth/signup', '/api/auth/verify-otp', '/api/auth/login', '/api/auth/resend-otp']) {
    assert.equal(allowed(`https://api.example.com${path}`), true, path)
  }
  assert.equal(allowed('https://api.example.com/api/store'), true)
  assert.equal(allowed('https://api.example.com/api/products'), true)
  assert.equal(allowed('https://api.example.com/api/me', 'GET'), true)
  assert.equal(allowed('https://api.example.com/api/storefront/explorer-test', 'GET'), true)
  assert.equal(allowed('https://api.example.com/api/store', 'POST', { ...base, createStore: false }), false)
  assert.equal(allowed('https://api.example.com/api/products', 'POST', { ...base, createProduct: false }), false)
  for (const [url, method] of [
    ['https://api.example.com/api/orders', 'POST'],
    ['https://api.example.com/api/orders/manual', 'POST'],
    ['https://api.example.com/api/payments/alatpay/plan', 'POST'],
    ['https://api.example.com/api/store', 'PUT'],
    ['https://api.example.com/api/store', 'DELETE'],
    ['https://api.example.com/api/products/123', 'PUT'],
    ['https://api.example.com/api/products/123', 'DELETE'],
    ['https://api.example.com/api/discounts', 'POST'],
    ['https://api.example.com/api/profile/avatar', 'PUT'],
    ['https://api.example.com/api/auth/signup?next=https://evil.example', 'DELETE'],
  ]) assert.equal(allowed(url, method), false, `${method} ${url}`)
  assert.equal(allowed('https://evil.example/api/auth/signup'), false)
  assert.equal(allowed('https://api.example.com.evil.example/api/auth/signup'), false)
  assert.equal(allowed('https://api.example.com/api/me', 'POST'), false)
  assert.equal(quickCartRequestAllowed({ url: 'https://api.example.com/api/store', method: 'OPTIONS', apiOrigin: API, input: base }), true)
})

test('QuickCart public paths do not expose checkout or account settings', () => {
  for (const path of ['/', '/marketplace', '/store/explorer-test', '/auth/login', '/auth/signup', '/app/overview', '/app/products']) {
    assert.equal(quickCartPublicPath(path), true, path)
  }
  for (const path of ['/app/orders', '/app/settings', '/app/premium', '/store/explorer-test/checkout', '/auth/forgot-password']) {
    assert.equal(quickCartPublicPath(path), false, path)
  }
})
