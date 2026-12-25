function clean(value, max = 500) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function uniqueEvidence(items, limit = 40) {
  const seen = new Set()
  const result = []
  for (const item of items) {
    const text = clean(item.text, 500)
    const key = text.toLowerCase()
    if (!text || seen.has(key)) continue
    seen.add(key)
    result.push({ ...item, text })
    if (result.length >= limit) break
  }
  return result
}

function pageSentences(page) {
  return clean(page.text, 8_000)
    .split(/(?<=[.!?])\s+/)
    .map((text) => clean(text, 260))
    .filter((text) => text.length >= 35 && text.length <= 260)
    .slice(0, 8)
}

/**
 * Convert observed browser output into an evidence pack for creative planning.
 * This function does not infer audience demographics or invent product claims.
 */
export function buildWebsiteIntelligence(exploration) {
  if (!exploration || !Array.isArray(exploration.pages) || exploration.pages.length === 0) {
    throw new Error('Website exploration must contain at least one successfully observed page')
  }

  const pages = exploration.pages.filter((page) => page && typeof page.url === 'string')
  if (!pages.length) throw new Error('Website exploration contains no valid page evidence')

  const facts = []
  const featureCandidates = []
  const transitions = []
  const navigation = []
  const images = []
  const sources = []

  for (const page of pages) {
    const source = { url: page.url, title: clean(page.title, 300) }
    sources.push(source)
    if (page.description) facts.push({
      text: page.description, sourceUrl: page.url, sourceTitle: source.title, evidenceType: 'meta-description',
    })
    for (const heading of Array.isArray(page.headings) ? page.headings : []) {
      facts.push({
        text: heading, sourceUrl: page.url, sourceTitle: source.title, evidenceType: 'visible-heading',
      })
      featureCandidates.push({
        text: heading, sourceUrl: page.url, sourceTitle: source.title,
        evidenceType: 'visible-heading', confidence: 'observed-label-not-verified-feature',
      })
    }
    for (const sentence of pageSentences(page)) facts.push({
      text: sentence, sourceUrl: page.url, sourceTitle: source.title, evidenceType: 'visible-page-text',
    })
    for (const link of Array.isArray(page.links) ? page.links : []) {
      if (!link?.href) continue
      const item = { label: clean(link.text, 180), url: link.href, sourceUrl: page.url }
      navigation.push(item)
      transitions.push({ from: page.url, to: link.href, label: item.label, observed: true })
    }
    for (const image of Array.isArray(page.images) ? page.images : []) {
      if (image?.src) images.push(image.src)
    }
  }

  const primary = pages[0]
  const evidence = uniqueEvidence(facts, 60)
  const candidateFeatures = uniqueEvidence(featureCandidates, 30)
  const keyPoints = uniqueEvidence(
    evidence.filter((item) => ['visible-heading', 'visible-page-text'].includes(item.evidenceType)),
    8,
  ).map((item) => item.text)

  const videoAnalysis = {
    sourceUrl: primary.url,
    title: clean(primary.title, 300),
    description: clean(primary.description, 700),
    headings: uniqueEvidence(pages.flatMap((page) => (page.headings || []).map((text) => ({ text }))), 60).map((item) => item.text),
    keyPoints,
    images: [...new Set(images)].slice(0, 8),
    pagesRead: pages.length,
    coverage: exploration.coverage || 'exploration-sample',
    warnings: Array.isArray(exploration.errors) && exploration.errors.length
      ? ['Some pages or browser operations reported errors; review the exploration report before publishing.']
      : [],
    sources,
  }

  return {
    sourceUrl: exploration.sourceUrl || primary.url,
    title: clean(primary.title, 300),
    description: clean(primary.description, 700),
    pageCount: pages.length,
    coverage: exploration.coverage || 'exploration-sample',
    facts: evidence,
    featureCandidates: candidateFeatures,
    navigation,
    discoveredJourneys: transitions,
    images: [...new Set(images)].slice(0, 30),
    audience: {
      value: null,
      status: 'not-established',
      reason: 'The captured evidence does not establish a target audience. Do not invent one.',
    },
    sellingPoints: {
      candidates: evidence.filter((item) => item.evidenceType === 'meta-description' || item.evidenceType === 'visible-page-text').slice(0, 12),
      status: 'evidence-candidates-require-editorial-review',
    },
    videoAnalysis,
    warnings: Array.isArray(exploration.errors) ? exploration.errors : [],
  }
}
