import { load } from 'cheerio'
import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'
import { ValidationError } from './validation.js'

export const MAX_HTML_BYTES = 2 * 1024 * 1024
export const MAX_TEXT_CHARS = 12_000
const SKIP_SELECTOR = 'script, style, noscript, template, svg'

export function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

export function unique(values, limit = Number.POSITIVE_INFINITY) {
  if (limit <= 0) return []
  const result = []
  const seen = new Set()
  for (const value of values) {
    const clean = cleanText(value)
    if (!clean || seen.has(clean.toLowerCase())) continue
    seen.add(clean.toLowerCase())
    result.push(clean)
    if (result.length >= limit) break
  }
  return result
}

export function canonicalUrl(value, baseUrl) {
  const parsed = new URL(value, baseUrl)
  parsed.hash = ''
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ['igsh', 'fbclid', 'gclid', 'mc_cid', 'mc_eid'].includes(key.toLowerCase())) {
      parsed.searchParams.delete(key)
    }
  }
  return parsed.toString()
}

function absoluteHttpUrl(value, baseUrl) {
  if (!value) return null
  try {
    const parsed = new URL(value, baseUrl)
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : null
  } catch {
    return null
  }
}

function metaContent($, names) {
  const accepted = new Set(names)
  let value = ''
  $('meta').each((_, element) => {
    const item = $(element)
    const key = (item.attr('property') || item.attr('name') || '').toLowerCase()
    if (!value && accepted.has(key)) value = item.attr('content') || ''
  })
  return cleanText(value)
}

export function extractPage(html, baseUrl) {
  const $ = load(html)
  $(SKIP_SELECTOR).remove()
  const paragraphs = unique($('p, li').map((_, element) => $(element).text()).get(), 40)
  const headings = unique($('h1, h2, h3, h4, h5, h6').map((_, element) => $(element).text()).get(), 12)
  const title = cleanText($('title').first().text()) || metaContent($, ['og:title'])
  const description = metaContent($, ['description', 'og:description', 'twitter:description'])
  const ogImage = metaContent($, ['og:image'])
  const images = unique([
    absoluteHttpUrl(ogImage, baseUrl),
    ...$('img').map((_, element) => absoluteHttpUrl($(element).attr('src') || '', baseUrl)).get(),
  ].filter(Boolean), 8)
  const links = $('a[href], link[href]').map((_, element) => {
    const item = $(element)
    const url = absoluteHttpUrl(item.attr('href') || '', baseUrl)
    if (!url) return null
    const aria = item.attr('aria-label') || ''
    const rel = `${item.attr('rel') || ''} ${/next/i.test(aria) ? 'next' : ''}`.trim()
    return { url, text: cleanText(item.text()) || url, rel }
  }).get().filter(Boolean)
  const byUrl = new Map()
  for (const link of links) {
    const previous = byUrl.get(link.url)
    byUrl.set(link.url, previous ? { ...previous, rel: `${previous.rel} ${link.rel}`.trim() } : link)
  }
  const allLinks = [...byUrl.values()]
  return {
    title,
    description: description || (paragraphs[0] || '').slice(0, 500),
    headings,
    paragraphs,
    images,
    links: allLinks.slice(0, 250),
    linksTruncated: allLinks.length > 250,
    text: cleanText($('body').text() || $.root().text()).slice(0, MAX_TEXT_CHARS),
    profileMeta: metaContent($, ['og:type']).toLowerCase() === 'profile',
  }
}

export function hostMatches(host, domain) {
  const cleanHost = (host || '').toLowerCase().replace(/^www\./, '')
  const cleanDomain = (domain || '').toLowerCase().replace(/^www\./, '')
  return cleanHost === cleanDomain || cleanHost.endsWith(`.${cleanDomain}`)
}

function cleanPath(path) {
  return path.replace(/\/+$/, '') || '/'
}

export function profileInfo(url, page) {
  const parsed = new URL(url)
  const host = (parsed.hostname || '').toLowerCase().replace(/^www\./, '')
  const parts = parsed.pathname.split('/').filter(Boolean)
  if (hostMatches(host, 'instagram.com') && parts.length === 1 && !['p', 'reel', 'tv', 'explore', 'accounts'].includes(parts[0])) {
    return { platform: 'instagram', handle: parts[0].replace(/^@/, ''), domain: 'instagram.com', basePath: `/${parts[0]}` }
  }
  if (hostMatches(host, 'tiktok.com') && parts.length === 1 && parts[0].startsWith('@')) {
    return { platform: 'tiktok', handle: parts[0].slice(1), domain: 'tiktok.com', basePath: `/${parts[0]}` }
  }
  if (hostMatches(host, 'youtube.com')) {
    if (parts.length >= 1 && parts[0].startsWith('@')) {
      return { platform: 'youtube', handle: parts[0].slice(1), domain: 'youtube.com', basePath: `/${parts[0]}` }
    }
    if (parts.length >= 2 && ['channel', 'c', 'user'].includes(parts[0])) {
      return { platform: 'youtube', handle: parts[1], domain: 'youtube.com', basePath: `/${parts[0]}/${parts[1]}` }
    }
  }
  if (page.profileMeta) return { platform: 'web', handle: host, domain: host, basePath: cleanPath(parsed.pathname) }
  return null
}

export function isProfilePost(profile, value) {
  const parsed = new URL(value)
  if (!hostMatches(parsed.hostname, profile.domain)) return false
  const path = parsed.pathname
  if (profile.platform === 'instagram') return /^\/(p|reel|tv)\//.test(path)
  if (profile.platform === 'tiktok') return path.startsWith(`/@${profile.handle}/video/`)
  if (profile.platform === 'youtube') {
    return (path === '/watch' && parsed.searchParams.has('v')) || path.startsWith('/shorts/')
  }
  return false
}

export function isProfilePath(profile, value) {
  let parsed
  try { parsed = new URL(value) } catch { return false }
  if (!hostMatches(parsed.hostname, profile.domain)) return false
  const path = cleanPath(parsed.pathname)
  const base = cleanPath(profile.basePath || '/')
  if (profile.platform === 'web') return path === base
  if (profile.platform === 'youtube') return path === base || path.startsWith(`${base}/`)
  return path === base
}

const PAGINATION_KEYS = new Set(['page', 'p', 'cursor', 'after', 'before', 'max_id', 'continuation', 'offset'])

export function isProfilePagination(profile, link, currentUrl) {
  let parsed
  try { parsed = new URL(link.url, currentUrl) } catch { return false }
  if (!isProfilePath(profile, link.url) || isProfilePost(profile, link.url)) return false
  const hasPagination = [...parsed.searchParams.keys()].some((key) => PAGINATION_KEYS.has(key.toLowerCase()))
  const relNext = String(link.rel || '').toLowerCase().split(/\s+/).includes('next')
  const youtubeTab = profile.platform === 'youtube' && /\/(videos|shorts|live|playlists)\/?$/.test(parsed.pathname)
  return hasPagination || relNext || youtubeTab
}

export function profileLinks(page, profile, currentUrl) {
  const posts = []
  const pages = []
  const seen = new Set()
  for (const link of page.links) {
    if (isProfilePost(profile, link.url)) {
      if (!seen.has(link.url)) { seen.add(link.url); posts.push(link.url) }
    } else if (isProfilePagination(profile, link, currentUrl)) {
      if (!seen.has(link.url)) { seen.add(link.url); pages.push(link.url) }
    }
  }
  return { posts, pages }
}

function sentences(value) {
  return cleanText(value).split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean)
}

export function keyPoints(page, extraPages = []) {
  const candidates = [...(page.headings || []), ...(page.paragraphs || []), page.description]
  for (const extra of extraPages) candidates.push(extra.title, extra.description, ...(extra.headings || []))
  const points = []
  const seen = new Set()
  for (const candidate of candidates) {
    for (const sentence of sentences(candidate)) {
      if (sentence.length < 12 || sentence.length > 240 || seen.has(sentence.toLowerCase())) continue
      seen.add(sentence.toLowerCase())
      points.push(sentence)
      if (points.length >= 40) return points
    }
  }
  if (!points.length) {
    const fallback = cleanText(page.description || page.title)
    if (fallback) points.push(fallback.slice(0, 240))
  }
  return points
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

export async function validatePublicUrl(value) {
  let parsed
  try { parsed = new URL(value) } catch { throw new ValidationError('Enter a valid URL') }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new ValidationError('Only public HTTP(S) URLs without credentials are allowed')
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new ValidationError('Private network page URLs are not allowed')
  }
  if (ipaddr.isValid(hostname)) {
    if (!publicAddress(hostname)) throw new ValidationError('Private network page URLs are not allowed')
    return parsed
  }
  let addresses
  try { addresses = await lookup(hostname, { all: true, verbatim: true }) } catch {
    throw new ValidationError('Page host could not be resolved')
  }
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
    throw new ValidationError('Private network page URLs are not allowed')
  }
  return parsed
}

export async function fetchPublicHtml(url, { maxBytes = MAX_HTML_BYTES, timeoutMs = 10_000 } = {}) {
  let current = url
  for (let redirect = 0; redirect < 5; redirect += 1) {
    await validatePublicUrl(current)
    const response = await fetch(current, {
      redirect: 'manual',
      headers: { 'user-agent': 'URL2VIDEO-vercel-reader/1.1', accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error('Page redirect did not include a location')
      await response.body?.cancel()
      current = new URL(location, current).toString()
      continue
    }
    if (!response.ok) throw new Error(`Page returned ${response.status}`)
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (contentType && !contentType.startsWith('text/html') && !contentType.startsWith('application/xhtml+xml')) {
      throw new Error(`Unexpected page content type: ${contentType}`)
    }
    if (!response.body) throw new Error('Page response had no body')
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new Error('Page HTML is too large')
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock()
    }
    return { finalUrl: current, html: new TextDecoder().decode(Buffer.concat(chunks)) }
  }
  throw new Error('Too many page redirects')
}

export async function readPublicPage(url, options = {}) {
  const { finalUrl, html } = await fetchPublicHtml(url, options)
  return { finalUrl, page: extractPage(html, finalUrl) }
}

/** Single-request analysis retained for the existing non-Vercel API. */
export async function analyzePublicPage(url, {
  includeProfile = true,
  maxProfilePosts = 5,
  fetchHtml = fetchPublicHtml,
} = {}) {
  maxProfilePosts = Math.max(0, Math.floor(Number(maxProfilePosts) || 0))
  const { finalUrl, html } = await fetchHtml(url)
  const page = extractPage(html, finalUrl)
  const warnings = []
  if (!page.text && !page.description) warnings.push('No readable page text was available; only metadata could be analyzed.')
  const profile = profileInfo(finalUrl, page)
  const sources = [{ url: finalUrl, title: page.title }]
  const extraPages = []
  let profileResult = null
  if (profile) {
    profileResult = { platform: profile.platform, handle: profile.handle, posts: [], postLimit: includeProfile ? maxProfilePosts : 0 }
    if (includeProfile && maxProfilePosts > 0) {
      const links = profileLinks(page, profile, finalUrl)
      const postUrls = links.posts.slice(0, maxProfilePosts)
      const posts = []
      for (const postUrl of postUrls) {
        try {
          const result = await fetchHtml(postUrl)
          const postPage = extractPage(result.html, result.finalUrl)
          const post = { url: result.finalUrl, title: postPage.title, description: postPage.description }
          posts.push(post)
          extraPages.push(postPage)
          sources.push({ url: result.finalUrl, title: post.title })
        } catch {
          warnings.push('Could not read a public profile post; it may be blocked or unavailable.')
        }
      }
      profileResult.posts = posts
      if (!postUrls.length) warnings.push('No public post links were available on this profile page.')
      else if (!posts.length) warnings.push('The profile page was readable, but its posts could not be read.')
      if (links.pages.length) warnings.push('This profile has additional pages; use Vercel resumable analysis for complete coverage.')
    }
  }
  const images = [...page.images]
  for (const extra of extraPages) images.push(...extra.images)
  return {
    sourceUrl: finalUrl,
    title: page.title,
    description: page.description,
    headings: page.headings,
    keyPoints: keyPoints(page, extraPages).slice(0, 8),
    images: unique(images, 8),
    text: cleanText([page.text, ...extraPages.map((extra) => extra.text)].join(' ')).slice(0, MAX_TEXT_CHARS),
    pagesRead: sources.length,
    coverage: profileResult?.posts.length ? 'public-profile-sample' : profileResult ? 'public-profile-page' : 'public-page',
    warnings,
    profile: profileResult,
    sources,
  }
}
