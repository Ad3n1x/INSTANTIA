import { detectKind } from './urlTools.ts'
import type { LinkMeta, PageAnalysis } from './urlTools'
import type { EditableScene } from './storyboard'

export interface ExplorerPage {
  id: string
  url: string
  requestedUrl?: string
  depth?: number
  title?: string
  description?: string
  headings?: string[]
  screenshot?: { url: string; size?: number } | null
}

export interface ExplorerFact {
  text: string
  sourceUrl?: string | null
}

export interface ExplorerReport {
  mode: 'read-only'
  sourceUrl: string | null
  pages: ExplorerPage[]
  failures?: Array<{ url: string; error: string }>
  intelligence: {
    sourceUrl?: string | null
    title?: string | null
    description?: string | null
    observedFacts: ExplorerFact[]
    featureCandidates?: Array<{ name: string; sourceUrl?: string | null }>
    navigationPaths?: Array<{ url: string; sourceUrl?: string | null }>
    branding?: { colors: string[] }
    images: string[]
    audience: null
    sellingPoints: string[]
    assumptions: string[]
  }
  plan: { scenes: Array<{
    id: string
    type: 'hook' | 'image' | 'text' | 'screenshot' | 'outro'
    title: string
    body: string
    narration: string
    image?: string | null
    prompt?: string
    duration: number
  }> }
  formSubmissions: 0
  warnings: string[]
}

export interface ExplorerJob {
  id: string
  kind: 'explore'
  url?: string
  status: 'queued' | 'processing' | 'failed' | 'canceled' | 'completed'
  stage: string
  progress: number
  error?: string
  input?: {
    mode: 'read-only'
    aspect?: '16:9' | '9:16' | '1:1' | '4:5'
    maxPages: number
    maxDepth: number
    viewport: 'desktop' | 'mobile' | 'tablet'
    includeImages: boolean
  } | null
  report?: ExplorerReport | null
}

export interface ExplorerJobInput {
  url: string
  aspect: '16:9' | '9:16' | '1:1' | '4:5'
  maxPages: number
  maxDepth: number
  viewport: 'desktop' | 'mobile' | 'tablet'
  includeImages: boolean
}

const clean = (value: unknown, max = 300): string => typeof value === 'string'
  ? value.replace(/\s+/g, ' ').trim().slice(0, max)
  : ''

function hostname(value: string): string {
  try { return new URL(value).hostname } catch { return value }
}

/** Convert only the allowlisted public report into the existing Studio model. */
export function explorerLinkMeta(report: ExplorerReport): LinkMeta | null {
  const sourceUrl = clean(report.sourceUrl || report.intelligence?.sourceUrl, 2048)
  if (!sourceUrl) return null
  const { kind, label } = detectKind(sourceUrl)
  const pages = Array.isArray(report.pages) ? report.pages.slice(0, 5) : []
  const intelligence = report.intelligence || {} as ExplorerReport['intelligence']
  const description = clean(intelligence.description, 700)
    || `Observed ${pages.length} public ${pages.length === 1 ? 'page' : 'pages'} with read-only website exploration.`
  const title = clean(intelligence.title, 200) || hostname(sourceUrl) || 'Website exploration'
  const keyPoints = (Array.isArray(intelligence.observedFacts) ? intelligence.observedFacts : [])
    .map((fact) => clean(fact?.text, 240)).filter(Boolean).slice(0, 4)
  const images = (Array.isArray(intelligence.images) ? intelligence.images : [])
    .map((image) => clean(image, 2048)).filter(Boolean).slice(0, 12)
  const analysis: PageAnalysis = {
    sourceUrl,
    title,
    description,
    headings: pages.flatMap((page) => Array.isArray(page.headings) ? page.headings.map((heading) => clean(heading, 240)) : []).filter(Boolean).slice(0, 80),
    keyPoints,
    images,
    pagesRead: pages.length,
    coverage: 'read-only-website-exploration',
    warnings: (Array.isArray(report.warnings) ? report.warnings : []).map((warning) => clean(warning, 500)).filter(Boolean).slice(0, 20),
    sources: pages.map((page) => ({ url: clean(page.url, 2048), title: clean(page.title, 300) })).filter((source) => source.url),
  }
  return {
    url: sourceUrl,
    kind,
    kindLabel: label,
    title,
    description,
    image: images[0] || null,
    screenshot: pages.find((page) => page.screenshot?.url)?.screenshot?.url || null,
    hostname: hostname(sourceUrl),
    youtubeId: null,
    favicon: null,
    analysis,
  }
}

/** Preserve the evidence-backed plan while making its timing exact and editable. */
export function explorerStoryboard(report: ExplorerReport, requestedDuration: number): EditableScene[] {
  const sourceScenes = Array.isArray(report.plan?.scenes) ? report.plan.scenes.slice(0, 12) : []
  if (!sourceScenes.length) return []
  const rounded = Number.isFinite(requestedDuration) ? Math.round(requestedDuration) : 18
  const total = Math.max(sourceScenes.length, Math.min(60, Math.max(6, rounded)))
  const base = Math.floor(total / sourceScenes.length)
  const remainder = total - base * sourceScenes.length
  return sourceScenes.map((scene, index) => {
    const body = clean(scene.body, 1200) || clean(scene.title, 240)
    return {
      id: `scene-${index + 1}`,
      type: ['hook', 'image', 'text', 'screenshot', 'outro'].includes(scene.type) ? scene.type : 'text',
      title: clean(scene.title, 240),
      body,
      narration: clean(scene.narration, 1200) || body,
      image: clean(scene.image, 2048) || null,
      duration: base + (index < remainder ? 1 : 0),
    }
  })
}

export function explorerSceneCount(report: ExplorerReport | null | undefined): number {
  return Array.isArray(report?.plan?.scenes) ? report.plan.scenes.length : 0
}

export function canResumeExplorerJob(job: ExplorerJob | null | undefined, url: string): boolean {
  return Boolean(job?.url === url && (job.status === 'queued' || job.status === 'processing'))
}

/** A completed report can also supply analysis when Analyze is used afterwards. */
export function canReuseExplorerJob(job: ExplorerJob | null | undefined, url: string): boolean {
  return Boolean(job?.url === url && ['queued', 'processing', 'completed'].includes(job.status))
}

export function isExplorerTimeout(error: unknown): boolean {
  return error instanceof Error && /Website exploration timed out/.test(error.message)
}
