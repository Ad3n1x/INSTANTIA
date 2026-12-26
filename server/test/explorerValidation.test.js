import test from 'node:test'
import assert from 'node:assert/strict'
import { parseExplorerInput, parseAuthorizedExplorerInput } from '../src/explorerValidation.js'

test('explorer input is bounded and read-only', () => {
  assert.deepEqual(parseExplorerInput({ url: 'https://example.com' }), {
    url: 'https://example.com/', mode: 'read-only', aspect: '16:9', maxPages: 3, maxDepth: 1,
    viewport: 'desktop', includeImages: true,
  })
  assert.equal(parseExplorerInput({ url: 'https://example.com', maxPages: 5, maxDepth: 2, viewport: 'mobile', includeImages: false }).viewport, 'mobile')
  assert.throws(() => parseExplorerInput({ url: 'https://example.com', maxPages: 6 }), /maxPages/)
  assert.throws(() => parseExplorerInput({ url: 'https://example.com', viewport: 'unknown' }), /viewport/)
  assert.throws(() => parseExplorerInput({ url: 'https://example.com', includeImages: 'yes' }), /includeImages/)
  assert.equal(parseExplorerInput({ url: 'https://example.com', aspect: '4:5' }).aspect, '4:5')
  assert.throws(() => parseExplorerInput({ url: 'https://example.com', aspect: '21:9' }), /aspect/)
})

test('authenticated QuickCart input is explicit, bounded, and server-authorized', () => {
  const target = 'https://quick-cart-ad3n1x.vercel.app'
  const api = 'https://quickcart-api-f7x7.onrender.com'
  const result = parseAuthorizedExplorerInput({
    url: target, mode: 'quickcart-seller', apiOrigin: api,
    createStore: true, createProduct: true, createVideo: true,
    storeName: 'Test Store', productName: 'Test Product', durationSec: 18,
  }, `${target}, ${api}`)
  assert.equal(result.mode, 'quickcart-seller')
  assert.equal(result.apiOrigin, api)
  assert.equal(result.createVideo, true)
  assert.deepEqual(result.authorizedOrigins, [target, api])
  assert.throws(() => parseExplorerInput({ url: target, mode: 'quickcart-seller', apiOrigin: api, password: 'secret' }), /not accepted/)
  assert.throws(() => parseExplorerInput({ url: target, mode: 'quickcart-seller', apiOrigin: api, otp: '123456' }), /not accepted/)
  assert.throws(() => parseAuthorizedExplorerInput({ url: target, mode: 'quickcart-seller', apiOrigin: 'https://evil.example' }, target), /not in/)
  assert.throws(() => parseAuthorizedExplorerInput({ url: `${target}/app/orders`, mode: 'quickcart-seller', apiOrigin: api }, `${target}, ${api}`), /starting path/)
})

test('read-only explorer derives its origin and ignores caller or environment origins', () => {
  const result = parseAuthorizedExplorerInput(
    { url: 'https://example.com', authorizedOrigins: ['https://evil.example'] },
    'https://allowed.example',
  )
  assert.deepEqual(result.authorizedOrigins, ['https://example.com'])
  assert.equal(result.url, 'https://example.com/')
  const other = parseAuthorizedExplorerInput({ url: 'https://other.example/path' }, '')
  assert.deepEqual(other.authorizedOrigins, ['https://other.example'])

  const seller = {
    url: 'https://quick-cart-ad3n1x.vercel.app',
    mode: 'quickcart-seller', apiOrigin: 'https://quickcart-api-f7x7.onrender.com',
  }
  assert.throws(
    () => parseAuthorizedExplorerInput(seller, ''),
    (error) => error.code === 'EXPLORER_NOT_CONFIGURED' && error.status === 503,
  )
})
