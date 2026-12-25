import { readPublicPage } from './pageReader.js'
import { ValidationError } from './validation.js'

function fallbackTitle(url) {
  try {
    const parsed = new URL(url)
    const segment = parsed.pathname.split('/').filter(Boolean).pop()
    if (segment) {
      const clean = decodeURIComponent(segment).replace(/[-_]+/g, ' ').replace(/\.\w+$/, '')
      if (clean.length > 2) return clean.charAt(0).toUpperCase() + clean.slice(1)
    }
    return parsed.hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function youtubeId(url) {
  const parsed = new URL(url)
  const host = parsed.hostname.replace(/^www\./, '')
  if (host === 'youtu.be') return parsed.pathname.split('/').filter(Boolean)[0] || null
  if (['youtube.com', 'm.youtube.com'].includes(host)) {
    const value = parsed.searchParams.get('v')
    if (value) return value
    const match = parsed.pathname.match(/\/(shorts|embed|live)\/([^/?#]+)/)
    return match?.[2] || null
  }
  return null
}

function linkType(url, youtube) {
  const host = new URL(url).hostname.replace(/^www\./, '')
  if (youtube) return ['youtube', 'YouTube Video']
  if (/\.(mp4|webm|mov|mkv|avi)(\?.*)?$/i.test(url)) return ['video-file', 'Video File']
  if (host.includes('tiktok.com')) return ['tiktok', 'TikTok']
  if (host.includes('instagram.com')) return ['instagram', 'Instagram']
  if (host.includes('twitter.com') || host.includes('x.com')) return ['twitter', 'X / Twitter']
  if (/(blog|article|news|post|story|medium\.com|dev\.to|hashnode|substack|wikipedia|arxiv|docs|guide)/i.test(host + new URL(url).pathname)) {
    return ['article', 'Article']
  }
  return ['webpage', 'Webpage']
}

export function metadataFromAnalysis(url, analysis = {}) {
  const parsed = new URL(url)
  const youtube = youtubeId(url)
  const [kind, kindLabel] = linkType(url, youtube)
  const images = Array.isArray(analysis.images) ? analysis.images.filter(Boolean) : []
  return {
    url,
    kind,
    kindLabel,
    title: analysis.title || fallbackTitle(url),
    description: analysis.description || '',
    image: images[0] || (youtube ? `https://img.youtube.com/vi/${youtube}/maxresdefault.jpg` : null),
    screenshot: null,
    hostname: parsed.hostname,
    youtubeId: youtube,
    favicon: null,
  }
}

export async function fetchMeta(url, { readPage = readPublicPage } = {}) {
  const parsed = new URL(url)
  const youtube = youtubeId(url)
  const [kind, kindLabel] = linkType(url, youtube)
  const base = {
    url,
    kind,
    kindLabel,
    title: fallbackTitle(url),
    description: '',
    image: youtube ? `https://img.youtube.com/vi/${youtube}/maxresdefault.jpg` : null,
    screenshot: null,
    hostname: parsed.hostname,
    youtubeId: youtube,
    favicon: null,
  }
  // Use the same bounded, DNS-pinned reader as analysis for every target,
  // including direct video files (whose content type is rejected after the
  // public-address check). Never delegate an arbitrary target URL to a
  // third-party metadata or screenshot service.
  try {
    const { page } = await readPage(url)
    const images = Array.isArray(page.images) ? page.images : []
    return {
      ...base,
      title: page.title || base.title,
      description: page.description || '',
      image: images[0] || base.image,
    }
  } catch (error) {
    // Network/DNS outages retain the useful offline metadata fallback. Invalid
    // or non-public destinations must remain explicit client errors instead.
    if (error instanceof ValidationError || error?.code === 'ERR_PUBLIC_URL') {
      throw error instanceof ValidationError ? error : new ValidationError(error.message)
    }
    return base
  }
}
