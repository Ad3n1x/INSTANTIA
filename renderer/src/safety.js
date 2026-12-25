import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024

function publicAddress(address) {
  try {
    let parsed = ipaddr.parse(address.split('%')[0])
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) parsed = parsed.toIPv4Address()
    return parsed.range() === 'unicast'
  } catch {
    return false
  }
}

export async function validatePublicUrl(value) {
  let parsed
  try { parsed = new URL(value) } catch { throw new Error('Invalid public image URL') }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error('Only public HTTP(S) images are allowed')
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) throw new Error('Private network images are not allowed')
  if (ipaddr.isValid(hostname)) {
    if (!publicAddress(hostname)) throw new Error('Private network images are not allowed')
    return parsed
  }
  let addresses
  try { addresses = await lookup(hostname, { all: true, verbatim: true }) } catch {
    throw new Error('Image host could not be resolved')
  }
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
    throw new Error('Private network images are not allowed')
  }
  return parsed
}

/** Fetch a bounded public image, revalidating every redirect destination. */
export async function fetchPublicImage(value, baseUrl, { maxBytes = MAX_IMAGE_BYTES, timeoutMs = 15_000 } = {}) {
  let current = new URL(value, baseUrl).toString()
  for (let redirect = 0; redirect < 5; redirect += 1) {
    await validatePublicUrl(current)
    const response = await fetch(current, {
      redirect: 'manual',
      headers: { 'user-agent': 'URL2VIDEO-cpu-renderer/1.0', accept: 'image/*' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) throw new Error('Image redirect did not include a location')
      current = new URL(location, current).toString()
      continue
    }
    if (!response.ok) throw new Error(`Image returned ${response.status}`)
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (contentType && !contentType.startsWith('image/')) throw new Error('Source URL did not return an image')
    if (!response.body) throw new Error('Image response had no body')
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { done, value: chunk } = await reader.read()
        if (done) break
        total += chunk.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new Error('Source image is too large')
        }
        chunks.push(Buffer.from(chunk))
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks)
  }
  throw new Error('Too many image redirects')
}
