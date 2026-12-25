/** Read the short-lived OIDC token that Vercel attaches to a Function request. */
export function requestOidcToken(req) {
  const headers = req?.headers
  if (!headers) return undefined
  const value = typeof headers.get === 'function'
    ? headers.get('x-vercel-oidc-token')
    : headers['x-vercel-oidc-token'] || headers['X-Vercel-Oidc-Token']
  if (typeof value !== 'string' || !value.trim()) return undefined
  return value.trim()
}
