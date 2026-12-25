export const EXPLORER_VIEWPORTS = Object.freeze({
  desktop: Object.freeze({ width: 1280, height: 720 }),
  tablet: Object.freeze({ width: 820, height: 1180 }),
  mobile: Object.freeze({ width: 390, height: 844 }),
})

export class ExplorerPolicyError extends Error {
  constructor(message, code, status = 403) {
    super(message)
    this.name = 'ExplorerPolicyError'
    this.code = code
    this.status = status
  }
}

/** Return a canonical origin, never a path or a caller-supplied credential. */
export function normalizeOrigin(value) {
  let parsed
  try { parsed = new URL(String(value)) } catch {
    throw new ExplorerPolicyError('Invalid explorer origin', 'EXPLORER_INVALID_ORIGIN', 400)
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new ExplorerPolicyError('Explorer origins must be public HTTP(S) origins without credentials', 'EXPLORER_INVALID_ORIGIN', 400)
  }
  return parsed.origin.toLowerCase()
}

/** Parse the server-owned origin allowlist. No wildcard origins are accepted. */
export function parseAllowedOrigins(value) {
  const values = Array.isArray(value) ? value : String(value || '').split(',')
  const origins = [...new Set(values.map((item) => String(item).trim()).filter(Boolean).map(normalizeOrigin))]
  return origins
}

export function originAllowed(value, allowedOrigins) {
  if (!Array.isArray(allowedOrigins)) return false
  try { return allowedOrigins.includes(normalizeOrigin(value)) } catch { return false }
}

/** Authorize the exact origin before any DNS lookup or browser launch. */
export function assertExplorerAuthorized(value, allowedOrigins) {
  const origins = Array.isArray(allowedOrigins) ? allowedOrigins : parseAllowedOrigins(allowedOrigins)
  if (!origins.length) {
    throw new ExplorerPolicyError(
      'Website exploration is not configured. Set EXPLORER_ALLOWED_ORIGINS to an explicit comma-separated origin allowlist.',
      'EXPLORER_NOT_CONFIGURED', 503,
    )
  }
  let origin
  try { origin = normalizeOrigin(value) } catch (error) { throw error }
  if (!origins.includes(origin)) {
    throw new ExplorerPolicyError(
      'The requested website origin is not in the explorer authorization allowlist',
      'EXPLORER_ORIGIN_NOT_ALLOWED', 403,
    )
  }
  return origin
}

export function explorerViewport(value = 'desktop') {
  if (!Object.prototype.hasOwnProperty.call(EXPLORER_VIEWPORTS, value)) {
    throw new ExplorerPolicyError('Unknown explorer viewport', 'EXPLORER_INVALID_VIEWPORT', 400)
  }
  const viewport = EXPLORER_VIEWPORTS[value]
  return { name: value, ...viewport }
}
