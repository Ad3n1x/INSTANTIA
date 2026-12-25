import { ASPECT_IDS, normalizeUrl, ValidationError } from './validation.js'
import {
  assertExplorerAuthorized,
  explorerViewport,
  parseAllowedOrigins,
} from '../../renderer/src/explorerPolicy.js'
import { parseQuickCartJourneyInput, quickCartPublicPath } from '../../renderer/src/quickCartPolicy.js'

const SENSITIVE_INPUT_KEY = /(?:password|passwd|otp|token|secret|authorization|cookie|credential)/i

function integer(value, fallback, min, max, label) {
  const parsed = value === undefined || value === null ? fallback : Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${label} must be an integer between ${min} and ${max}`)
  }
  return parsed
}

/** Validate only bounded, read-only exploration options. */
export function parseExplorerInput(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Invalid explorer payload')
  const viewport = body.viewport ?? 'desktop'
  const aspect = body.aspect ?? '16:9'
  explorerViewport(viewport)
  if (!ASPECT_IDS.includes(aspect)) throw new ValidationError('Unknown aspect ratio')
  for (const key of ['includeImages']) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') throw new ValidationError(`${key} must be a boolean`)
  }
  for (const key of Object.keys(body)) {
    if (SENSITIVE_INPUT_KEY.test(key)) throw new ValidationError('Credentials, tokens, cookies, and OTP values are not accepted')
  }
  const common = {
    url: normalizeUrl(body.url),
    aspect,
    maxPages: integer(body.maxPages, 3, 1, 5, 'maxPages'),
    maxDepth: integer(body.maxDepth, 1, 0, 2, 'maxDepth'),
    viewport,
    includeImages: body.includeImages ?? true,
  }
  const mode = body.mode ?? 'read-only'
  if (mode === 'read-only') return { ...common, mode: 'read-only' }
  if (mode !== 'quickcart-seller') throw new ValidationError('Unknown explorer mode')
  try {
    return { ...common, ...parseQuickCartJourneyInput(body) }
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid QuickCart journey input')
  }
}

/**
 * Authorization is server-owned. Callers cannot supply an allowlist in the
 * request body, and an unconfigured explorer fails closed.
 */
export function parseAuthorizedExplorerInput(body, allowedOrigins) {
  const input = parseExplorerInput(body)
  const origins = parseAllowedOrigins(allowedOrigins)
  assertExplorerAuthorized(input.url, origins)
  if (input.mode === 'quickcart-seller') {
    assertExplorerAuthorized(input.apiOrigin, origins)
    if (!quickCartPublicPath(new URL(input.url).pathname)) {
      throw new ValidationError('The QuickCart starting path is not allowed')
    }
  }
  return { ...input, authorizedOrigins: origins }
}
