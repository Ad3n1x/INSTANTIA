import { normalizeOrigin } from './explorerPolicy.js'

// This module intentionally contains no credentials or browser code. The same
// policy is used by the API producer and the Daemon before any mutation is sent.

const text = (value, max, fallback = '') => {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') throw new Error('Journey text fields must be strings')
  const cleaned = value.replace(/\s+/g, ' ').trim()
  if (cleaned.length > max) throw new Error(`Journey text field exceeds ${max} characters`)
  return cleaned || fallback
}

const SENSITIVE_INPUT_KEY = /(?:password|passwd|otp|token|secret|authorization|cookie|credential)/i

const boolean = (value, fallback) => {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new Error('Journey flags must be booleans')
  return value
}

const integer = (value, fallback, min, max, label) => {
  const parsed = value === undefined ? fallback : Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}`)
  }
  return parsed
}

/** Validate only the bounded, non-payment QuickCart seller actions. */
export function parseQuickCartJourneyInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid QuickCart journey input')
  for (const key of Object.keys(input)) {
    if (SENSITIVE_INPUT_KEY.test(key)) throw new Error('Credentials, tokens, cookies, and OTP values are not accepted in journey input')
  }
  let apiOrigin
  try { apiOrigin = normalizeOrigin(input.apiOrigin) } catch {
    throw new Error('A valid QuickCart API origin is required')
  }
  const price = input.productPrice === undefined ? 0 : Number(input.productPrice)
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000_000) {
    throw new Error('productPrice must be between 0 and 1000000000')
  }
  const result = {
    mode: 'quickcart-seller',
    apiOrigin,
    createStore: boolean(input.createStore, true),
    createProduct: boolean(input.createProduct, true),
    createVideo: boolean(input.createVideo, true),
    storeName: text(input.storeName, 80, 'QuickCart Explorer Test'),
    storeSlug: text(input.storeSlug, 48, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
    productName: text(input.productName, 80, 'Explorer Test Product'),
    productDescription: text(input.productDescription, 500, 'A clearly labeled test product created by the URL2VIDEO explorer.'),
    productPrice: price,
    productStock: integer(input.productStock, 1, 0, 1_000_000, 'productStock'),
    durationSec: integer(input.durationSec, 18, 6, 60, 'durationSec'),
  }
  if (!/test/i.test(result.storeName) || !/test/i.test(result.productName)) {
    throw new Error('QuickCart test store and product names must be clearly labeled as test')
  }
  if (result.storeSlug && !result.storeSlug.includes('test')) {
    throw new Error('QuickCart test store slugs must contain "test"')
  }
  return result
}

const AUTH_POST_PATHS = new Set([
  '/api/auth/signup', '/api/auth/verify-otp', '/api/auth/login', '/api/auth/resend-otp',
])
const READ_GET_PATHS = new Set([
  '/api/me', '/api/products', '/api/orders', '/api/plan', '/api/discounts', '/api/marketplace',
])

function apiPathAllowed(pathname) {
  return AUTH_POST_PATHS.has(pathname) || READ_GET_PATHS.has(pathname)
    || pathname === '/api/store' || pathname === '/api/products'
    || /^\/api\/storefront\/[A-Za-z0-9-]+\/?$/.test(pathname)
}

/**
 * Return true only for reads and the small set of intentional test writes.
 * OPTIONS is a preflight, not a mutation; the actual request is checked again.
 */
export function quickCartRequestAllowed({ url, method, apiOrigin, input }) {
  let parsed
  try { parsed = new URL(url) } catch { return false }
  const verb = String(method || 'GET').toUpperCase()
  if (!['http:', 'https:'].includes(parsed.protocol)) return false
  const isApi = parsed.origin.toLowerCase() === apiOrigin
  if (verb === 'OPTIONS') return isApi && apiPathAllowed(parsed.pathname)
  if (!isApi) return ['GET', 'HEAD'].includes(verb)
  if (['GET', 'HEAD'].includes(verb)) {
    return READ_GET_PATHS.has(parsed.pathname)
      || /^\/api\/storefront\/[A-Za-z0-9-]+\/?$/.test(parsed.pathname)
  }
  if (verb !== 'POST') return false
  if (AUTH_POST_PATHS.has(parsed.pathname)) return true
  if (parsed.pathname === '/api/store') return input.createStore === true
  if (parsed.pathname === '/api/products') return input.createProduct === true
  return false
}

export function quickCartPublicPath(pathname = '/') {
  return /^\/(?:marketplace|store\/[A-Za-z0-9-]+)?\/?$/.test(pathname)
    || /^\/auth\/(?:login|signup)$/.test(pathname)
    || /^\/app(?:\/(?:overview|products|dashboard))?\/?$/.test(pathname)
}
