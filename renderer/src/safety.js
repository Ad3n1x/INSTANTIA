import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'
import { originAllowed } from './explorerPolicy.js'

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024

function publicAddress(address) {
  try {
    let parsed = ipaddr.parse(address.split('%')[0])
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) parsed = parsed.toIPv4Address()
    // ipaddr.js classifies private, loopback, link-local, reserved, multicast,
    // documentation, and benchmark ranges separately from public unicast.
    return parsed.range() === 'unicast'
  } catch {
    return false
  }
}

function literalAddress(hostname) {
  if (!ipaddr.isValid(hostname)) return null
  const parsed = ipaddr.parse(hostname)
  return { address: hostname, family: parsed.kind() === 'ipv6' ? 6 : 4 }
}

async function parseAndResolve(value, lookupFn) {
  let parsed
  try { parsed = new URL(value) } catch { throw new Error('Invalid public image URL') }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error('Only public HTTP(S) images are allowed')
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) throw new Error('Private network images are not allowed')
  const literal = literalAddress(hostname)
  if (literal) {
    if (!publicAddress(literal.address)) throw new Error('Private network images are not allowed')
    return { parsed, addresses: [literal] }
  }
  let addresses
  try { addresses = await lookupFn(hostname, { all: true, verbatim: true }) } catch {
    throw new Error('Image host could not be resolved')
  }
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
    throw new Error('Private network images are not allowed')
  }
  return {
    parsed,
    addresses: addresses.map(({ address, family }) => ({
      address,
      family: family || (ipaddr.parse(address.split('%')[0]).kind() === 'ipv6' ? 6 : 4),
    })),
  }
}

export async function validatePublicUrl(value, { lookupFn = lookup } = {}) {
  return (await parseAndResolve(value, lookupFn)).parsed
}

/** Resolve once and return the exact addresses the transport must use. */
export async function resolvePublicUrl(value, { lookupFn = lookup } = {}) {
  return parseAndResolve(value, lookupFn)
}

function requestPinned(parsed, addresses, { timeoutMs, headers, method = 'GET', body = null }) {
  return new Promise((resolve, reject) => {
    const transport = parsed.protocol === 'https:' ? https : http
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const request = transport.request(parsed, {
      method,
      headers: headers || {
        'user-agent': 'URL2VIDEO-cpu-renderer/1.0',
        accept: 'image/*',
      },
      // Native HTTP(S) uses this lookup for the actual socket connection. The
      // hostname remains intact for virtual hosting and TLS SNI, but DNS cannot
      // be resolved a second time to a private address after validation.
      lookup: (hostname, options, callback) => {
        const values = addresses.map(({ address, family }) => ({ address, family }))
        if (typeof options === 'object' && options.all) callback(null, values)
        else {
          const selected = values[0]
          if (!selected) return callback(new Error('No validated addresses available'))
          callback(null, selected.address, selected.family)
        }
      },
    }, (response) => {
      if (settled) {
        response.resume()
        return
      }
      settled = true
      resolve(response)
    })
    request.once('error', fail)
    request.setTimeout(timeoutMs, () => request.destroy(new Error('Image request timed out')))
    if (body !== null && body !== undefined) request.write(body)
    request.end()
  })
}

async function readBody(response, maxBytes, label = 'resource') {
  const chunks = []
  let total = 0
  for await (const chunk of response) {
    total += chunk.byteLength
    if (total > maxBytes) {
      response.destroy()
      throw new Error(`Source ${label} is too large`)
    }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

/** Fetch bounded public bytes with DNS pinning on every redirect. */
export async function fetchPublicBuffer(value, baseUrl, {
  maxBytes = MAX_IMAGE_BYTES, timeoutMs = 15_000, lookupFn = lookup,
  request = requestPinned,
  headers,
  allowedContentTypes = null,
  allowedOrigins = null,
  followRedirects = true,
  method = 'GET',
  allowedMethods = ['GET', 'HEAD'],
  body = null,
  allowErrorStatuses = false,
  label = 'resource',
} = {}) {
  const normalizedMethod = String(method).toUpperCase()
  if (!allowedMethods.includes(normalizedMethod)) throw new Error(`Unsupported ${label} method`)
  let current
  try { current = baseUrl ? new URL(value, baseUrl).toString() : new URL(value).toString() } catch {
    throw new Error(`Invalid public ${label} URL`)
  }
  for (let redirect = 0; redirect < 5; redirect += 1) {
    if (allowedOrigins && !originAllowed(current, allowedOrigins)) {
      throw new Error(`${label} URL is outside the authorized origin allowlist`)
    }
    const { parsed, addresses } = await resolvePublicUrl(current, { lookupFn })
    const response = await request(parsed, addresses, { timeoutMs, headers, method: normalizedMethod, body })
    const responseHeaders = response.headers || {}
    const contentType = String(responseHeaders['content-type'] || '').toLowerCase()
    if (response.statusCode >= 300 && response.statusCode < 400) {
      const location = responseHeaders.location
      response.resume()
      if (!location) throw new Error(`${label} redirect did not include a location`)
      const redirectUrl = new URL(location, current).toString()
      if (!followRedirects) {
        return {
          finalUrl: current, redirectUrl, body: Buffer.alloc(0), contentType,
          statusCode: response.statusCode, headers: responseHeaders,
        }
      }
      if (!['GET', 'HEAD'].includes(normalizedMethod)) {
        throw new Error(`${label} redirects are not followed for ${normalizedMethod} requests`)
      }
      current = redirectUrl
      continue
    }
    if ((response.statusCode < 200 || response.statusCode >= 300) && !allowErrorStatuses) {
      response.resume()
      throw new Error(`${label} returned ${response.statusCode}`)
    }
    if (contentType && allowedContentTypes
      && !allowedContentTypes.some((allowed) => contentType.startsWith(allowed))) {
      response.resume()
      throw new Error(`Source URL did not return ${label} content`)
    }
    const responseBody = await readBody(response, maxBytes, label)
    return {
      finalUrl: current, body: responseBody, contentType,
      statusCode: response.statusCode, headers: responseHeaders,
    }
  }
  throw new Error(`Too many ${label} redirects`)
}

/** Fetch a bounded public image, revalidating and pinning every redirect. */
export async function fetchPublicImage(value, baseUrl, options = {}) {
  const result = await fetchPublicBuffer(value, baseUrl, {
    ...options,
    maxBytes: options.maxBytes ?? MAX_IMAGE_BYTES,
    allowedContentTypes: ['image/'],
    label: 'image',
  })
  return result.body
}
