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

export async function fetchMeta(url) {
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
  try {
    const response = await fetch(`https://api.microlink.io?url=${encodeURIComponent(url)}&meta=true`, {
      signal: AbortSignal.timeout(10_000),
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return base
    const json = await response.json()
    const data = json?.data
    if (!data) return base
    return {
      ...base,
      title: data.title || base.title,
      description: data.description || '',
      image: data.image?.url || base.image,
      favicon: data.logo?.url || null,
      hostname: data.publisher || base.hostname,
      screenshot: `https://api.microlink.io?url=${encodeURIComponent(url)}&screenshot=true&embed=screenshot.url`,
    }
  } catch {
    return base
  }
}
