const text = (value, max = 300) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
const unique = (values) => [...new Set(values.filter(Boolean))]

function source(page) {
  return text(page?.url || page?.requestedUrl || '', 2048)
}

/**
 * Convert bounded browser observations into claims that always point back to
 * a captured page. Audience and marketing claims remain explicitly unset.
 */
export function buildWebsiteIntelligence(pages = []) {
  const observed = Array.isArray(pages) ? pages.filter((page) => page && typeof page === 'object') : []
  const first = observed[0] || {}
  const facts = []
  const features = []
  const navigation = []
  const colors = []
  const images = []

  for (const page of observed.slice(0, 5)) {
    const url = source(page)
    if (!url) continue
    if (text(page.title, 200)) facts.push({ text: `Page title: ${text(page.title, 200)}`, sourceUrl: url })
    for (const heading of Array.isArray(page.headings) ? page.headings.slice(0, 12) : []) {
      const value = text(heading, 240)
      if (value) facts.push({ text: `Heading: ${value}`, sourceUrl: url })
    }
    for (const control of Array.isArray(page.controls) ? page.controls.slice(0, 20) : []) {
      const label = text(control?.label || control?.name || control?.tag, 120)
      if (!label) continue
      const feature = `${control?.tag || 'control'}: ${label}`
      if (!features.some((item) => item.name === feature)) {
        features.push({ name: feature, sourceUrl: url })
      }
    }
    for (const link of Array.isArray(page.links) ? page.links.slice(0, 20) : []) {
      if (text(link, 2048)) navigation.push({ url: text(link, 2048), sourceUrl: url })
    }
    for (const color of Array.isArray(page.colors) ? page.colors.slice(0, 8) : []) {
      const value = text(color, 40)
      if (/^#[0-9a-f]{6}$/i.test(value) && !colors.includes(value.toLowerCase())) colors.push(value.toLowerCase())
    }
    for (const image of Array.isArray(page.images) ? page.images.slice(0, 8) : []) {
      const value = text(image, 2048)
      if (value && !images.includes(value)) images.push(value)
    }
  }

  return {
    sourceUrl: source(first) || null,
    title: text(first.title, 200) || null,
    description: text(first.description, 700) || null,
    observedFacts: unique(facts.map((fact) => fact.text)).slice(0, 24).map((value) => ({
      text: value,
      sourceUrl: facts.find((fact) => fact.text === value)?.sourceUrl || null,
    })),
    featureCandidates: features.slice(0, 16),
    navigationPaths: navigation.slice(0, 24),
    branding: { colors: colors.slice(0, 8) },
    images: images.slice(0, 12),
    // These are deliberately not inferred from a landing page alone.
    audience: null,
    sellingPoints: [],
    assumptions: ['Audience and selling points require human review.'],
  }
}
