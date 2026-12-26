export type UrlKind =
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'twitter'
  | 'video-file'
  | 'article'
  | 'webpage'
  | 'generic'

export interface PageAnalysis {
  sourceUrl: string
  title: string
  description: string
  headings: string[]
  keyPoints: string[]
  images: string[]
  pagesRead: number
  coverage: string
  warnings: string[]
  profile?: {
    platform: string
    handle: string
    posts: Array<{ url: string; title: string; description: string }>
    postLimit: number | null
    complete?: boolean
    discoveredPosts?: number
    failedPosts?: number
    profilePagesRead?: number
  } | null
  sources?: Array<{ url: string; title: string }>
}

export interface LinkMeta {
  url: string
  kind: UrlKind
  kindLabel: string
  title: string
  description: string
  image: string | null
  screenshot: string | null
  hostname: string
  youtubeId: string | null
  favicon: string | null
  analysis?: PageAnalysis | null
}

const VIDEO_EXT = /\.(mp4|webm|mov|mkv|avi)(\?.*)?$/i
const ARTICLE_HINTS = [
  'blog', 'article', 'news', 'post', 'story', 'medium.com', 'dev.to',
  'hashnode', 'substack', 'wikipedia', 'arxiv', 'docs', 'guide',
]

export function normalizeUrl(raw: string): string | null {
  let s = raw.trim()
  if (!s) return null
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s
  try {
    const u = new URL(s)
    if (!u.hostname.includes('.')) return null
    return u.toString()
  } catch {
    return null
  }
}

export function getYouTubeId(url: string): string | null {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\./, '')
    if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const v = u.searchParams.get('v')
      if (v) return v
      const m = u.pathname.match(/\/(shorts|embed|live)\/([^/?#]+)/)
      if (m) return m[2]
    }
  } catch { /* ignore */ }
  return null
}

export function detectKind(url: string): { kind: UrlKind; label: string } {
  const yt = getYouTubeId(url)
  if (yt) return { kind: 'youtube', label: 'YouTube Video' }
  let host = ''
  let path = ''
  try {
    const u = new URL(url)
    host = u.hostname.replace(/^www\./, '')
    path = u.pathname.toLowerCase()
  } catch { /* ignore */ }

  if (host.includes('tiktok.com')) return { kind: 'tiktok', label: 'TikTok' }
  if (host.includes('instagram.com')) return { kind: 'instagram', label: 'Instagram' }
  if (host.includes('twitter.com') || host.includes('x.com')) return { kind: 'twitter', label: 'X / Twitter' }
  if (VIDEO_EXT.test(url)) return { kind: 'video-file', label: 'Video File' }
  if (ARTICLE_HINTS.some((h) => host.includes(h) || path.includes(h))) {
    return { kind: 'article', label: 'Article' }
  }
  if (host) return { kind: 'webpage', label: 'Webpage' }
  return { kind: 'generic', label: 'Link' }
}

/** Profile roots need the existing complete-profile analysis, not a landing-page crawl. */
export function isProfileUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    const host = (parsed.hostname || '').toLowerCase().replace(/^www\./, '')
    const parts = parsed.pathname.split('/').filter(Boolean)
    if ((host === 'instagram.com' || host.endsWith('.instagram.com'))) {
      return parts.length === 1 && !['p', 'reel', 'tv', 'explore', 'accounts'].includes(parts[0])
    }
    if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
      return parts.length === 1 && parts[0].startsWith('@')
    }
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
      // Keep this conservative and identical to the server-side profile guard.
      // A profile receipt must never be replaced by a landing-page crawl.
      return Boolean(parts[0]?.startsWith('@')) || ['channel', 'c', 'user'].includes(parts[0])
    }
  } catch { /* the caller has already normalized the URL */ }
  return false
}

function fallbackTitle(url: string): string {
  try {
    const u = new URL(url)
    const seg = u.pathname.split('/').filter(Boolean).pop()
    if (seg) {
      const clean = decodeURIComponent(seg).replace(/[-_]+/g, ' ').replace(/\.\w+$/, '')
      if (clean.length > 2) return clean.charAt(0).toUpperCase() + clean.slice(1)
    }
    return u.hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * Fetch metadata through the configured same-origin/API endpoint.
 * Without that secured backend, retain basic link metadata rather than sending
 * an arbitrary target URL to a third-party metadata or screenshot service.
 */
export async function fetchMeta(url: string, apiBaseUrl = ''): Promise<LinkMeta> {
  const { kind, label } = detectKind(url)
  const ytId = getYouTubeId(url)
  let hostname = ''
  try { hostname = new URL(url).hostname } catch { hostname = url }

  const base: LinkMeta = {
    url,
    kind,
    kindLabel: label,
    title: fallbackTitle(url),
    description: '',
    image: ytId ? `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg` : null,
    screenshot: null,
    hostname,
    youtubeId: ytId,
    favicon: null,
  }

  if (apiBaseUrl) {
    try {
      const apiRoot = apiBaseUrl === 'same-origin' || apiBaseUrl === '/' ? '' : apiBaseUrl.replace(/\/+$/, '')
      const response = await fetch(`${apiRoot}/api/meta?url=${encodeURIComponent(url)}`, {
        signal: AbortSignal.timeout(10000),
      })
      if (response.ok) {
        const data = await response.json()
        if (data && typeof data.title === 'string') {
          return { ...base, ...data, url, analysis: data.analysis ?? base.analysis ?? null }
        }
      }
    } catch {
      // The direct metadata request below remains available if the API is down.
    }
  }

  return base
}

export function youtubeEmbed(url: string): string | null {
  const id = getYouTubeId(url)
  return id ? `https://www.youtube.com/embed/${id}` : null
}

export function isValidUrl(s: string): boolean {
  return normalizeUrl(s) !== null
}
