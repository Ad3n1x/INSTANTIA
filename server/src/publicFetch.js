import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'

function publicUrlError(message) {
  const error = new Error(message)
  error.code = 'ERR_PUBLIC_URL'
  return error
}

function publicAddress(address) {
  try {
    let parsed = ipaddr.parse(address.split('%')[0])
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) parsed = parsed.toIPv4Address()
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
  try { parsed = new URL(value) } catch { throw publicUrlError('Enter a valid URL') }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw publicUrlError('Only public HTTP(S) URLs without credentials are allowed')
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw publicUrlError('Private network page URLs are not allowed')
  }
  const literal = literalAddress(hostname)
  if (literal) {
    if (!publicAddress(literal.address)) throw publicUrlError('Private network page URLs are not allowed')
    return { parsed, addresses: [literal] }
  }
  let addresses
  try { addresses = await lookupFn(hostname, { all: true, verbatim: true }) } catch {
    throw new Error('Page host could not be resolved')
  }
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
    throw publicUrlError('Private network page URLs are not allowed')
  }
  return {
    parsed,
    addresses: addresses.map(({ address, family }) => ({
      address,
      family: family || (ipaddr.parse(address.split('%')[0]).kind() === 'ipv6' ? 6 : 4),
    })),
  }
}

export async function resolvePublicUrl(value, { lookupFn = lookup } = {}) {
  return parseAndResolve(value, lookupFn)
}

function requestPinned(parsed, addresses, { timeoutMs, headers }) {
  return new Promise((resolve, reject) => {
    const transport = parsed.protocol === 'https:' ? https : http
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const request = transport.request(parsed, {
      method: 'GET', headers,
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
      if (settled) { response.resume(); return }
      settled = true
      resolve(response)
    })
    request.once('error', fail)
    request.setTimeout(timeoutMs, () => request.destroy(new Error('Page request timed out')))
    request.end()
  })
}

async function readBody(response, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of response) {
    total += chunk.byteLength
    if (total > maxBytes) {
      response.destroy()
      throw new Error('Page HTML is too large')
    }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

/** Fetch a bounded public document with DNS pinning on every redirect. */
export async function fetchPublicBuffer(value, {
  maxBytes = 2 * 1024 * 1024,
  timeoutMs = 10_000,
  lookupFn = lookup,
  request = requestPinned,
  headers = { 'user-agent': 'URL2VIDEO-vercel-reader/1.1', accept: 'text/html,application/xhtml+xml' },
  allowedContentTypes = ['text/html', 'application/xhtml+xml'],
} = {}) {
  let current = value
  for (let redirect = 0; redirect < 5; redirect += 1) {
    const { parsed, addresses } = await resolvePublicUrl(current, { lookupFn })
    const response = await request(parsed, addresses, { timeoutMs, headers })
    if (response.statusCode >= 300 && response.statusCode < 400) {
      const location = response.headers.location
      response.resume()
      if (!location) throw new Error('Page redirect did not include a location')
      current = new URL(location, current).toString()
      continue
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.resume()
      throw new Error(`Page returned ${response.statusCode}`)
    }
    const contentType = String(response.headers['content-type'] || '').toLowerCase()
    if (contentType && !allowedContentTypes.some((allowed) => contentType.startsWith(allowed))) {
      response.resume()
      throw new Error(`Unexpected page content type: ${contentType}`)
    }
    const body = await readBody(response, maxBytes)
    return { finalUrl: current, body }
  }
  throw new Error('Too many page redirects')
}
