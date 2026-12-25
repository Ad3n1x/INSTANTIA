import type { LinkMeta, PageAnalysis } from './urlTools'
import type { Scene } from './videoEngine'
import type { ExplorerJob, ExplorerJobInput } from './explorer'

export interface HybridJob {
  id: string
  kind?: 'render' | 'analysis'
  status: 'queued' | 'processing' | 'failed' | 'canceled' | 'completed'
  stage: string
  progress: number
  error?: string
  size?: number
  mimeType?: string
  outputUrl?: string
  downloadUrl?: string | null
  captionsUrl?: string | null
  analysis?: PageAnalysis | null
  meta?: LinkMeta
  analysisJobId?: string | null
  nextCursor?: string | null
  warnings?: string[]
}

export interface HybridJobInput {
  url: string
  template: string
  aspect: string
  durationSec: number
  aiClips: boolean
  narration: boolean
  music: boolean
  analysisJobId?: string | null
  includeProfile?: boolean
  analysis?: PageAnalysis | null
  script?: string | null
  voice?: string
  scenes?: Scene[]
  browserCapture?: boolean
}

const rawBase = (import.meta.env.VITE_API_URL || '').trim()
const sameOriginApi = rawBase === 'same-origin' || rawBase === '/'
export const API_BASE_URL = sameOriginApi ? '' : rawBase.replace(/\/+$/, '')
export const hybridApiEnabled = Boolean(rawBase)
export const vercelServerlessEnabled = import.meta.env.VITE_VERCEL === '1'

export function apiUrl(path: string): string {
  return sameOriginApi || vercelServerlessEnabled ? path : `${API_BASE_URL}${path}`
}

function requireApi() {
  if (!hybridApiEnabled && !vercelServerlessEnabled) throw new Error('API is not configured')
}

async function parseResponse<T = HybridJob>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as T & { error?: string }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`)
  return data
}

export async function createHybridJob(input: HybridJobInput): Promise<HybridJob> {
  requireApi()
  const response = await fetch(apiUrl('/api/jobs'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  return parseResponse(response) as Promise<HybridJob>
}

/** Vercel jobs always use the server-side CPU renderer, never the browser encoder. */
export async function createVercelRenderJob(input: HybridJobInput): Promise<HybridJob> {
  return createHybridJob({ ...input, aiClips: false })
}

export async function createAnalysisJob(
  url: string,
  signal?: AbortSignal,
  onUpdate?: (job: HybridJob) => void,
  resumeCursor: string | null = null,
): Promise<HybridJob> {
  if (vercelServerlessEnabled) {
    let cursor: string | null = resumeCursor
    const cursors = new Set<string>(resumeCursor ? [resumeCursor] : [])
    while (true) {
      if (signal?.aborted) throw new DOMException('Analysis cancelled', 'AbortError')
      const response = await fetch(apiUrl('/api/analyze'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url, includeProfile: true, cursor }),
        signal,
      })
      const job = await parseResponse(response) as HybridJob
      onUpdate?.(job)
      if (job.status === 'completed') {
        if (!job.analysis) throw new Error('Analysis finished without readable content')
        return job
      }
      if (!job.nextCursor || cursors.has(job.nextCursor)) {
        throw new Error('Vercel analysis stopped before coverage was complete')
      }
      cursors.add(job.nextCursor)
      cursor = job.nextCursor
    }
  }
  requireApi()
  const response = await fetch(apiUrl('/api/analyze'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, includeProfile: true }),
    signal,
  })
  return parseResponse(response) as Promise<HybridJob>
}

/** Start only the explicit read-only explorer mode from the Studio. */
export async function createExplorerJob(input: ExplorerJobInput, signal?: AbortSignal): Promise<ExplorerJob> {
  requireApi()
  const response = await fetch(apiUrl('/api/explore'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, mode: 'read-only' }),
    signal,
  })
  return parseResponse<ExplorerJob>(response)
}

export async function getExplorerJob(id: string, signal?: AbortSignal): Promise<ExplorerJob> {
  requireApi()
  const response = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(id)}`), { signal })
  return parseResponse<ExplorerJob>(response)
}

export async function cancelExplorerJob(id: string): Promise<ExplorerJob> {
  requireApi()
  const response = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(id)}/cancel`), { method: 'POST' })
  return parseResponse<ExplorerJob>(response)
}

export async function waitForExplorerJob(
  id: string,
  onUpdate: (job: ExplorerJob) => void,
  signal?: AbortSignal,
): Promise<ExplorerJob> {
  const deadline = Date.now() + 10 * 60 * 1000
  while (true) {
    if (signal?.aborted) throw new DOMException('Website exploration cancelled', 'AbortError')
    if (Date.now() > deadline) throw new Error('Website exploration timed out; the job can be checked again later')
    const job = await getExplorerJob(id, signal)
    onUpdate(job)
    if (job.status === 'completed') return job
    if (job.status === 'failed' || job.status === 'canceled') {
      throw new Error(job.error || `Website exploration ${job.status}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
}

export async function getHybridJob(id: string, signal?: AbortSignal): Promise<HybridJob> {
  requireApi()
  const response = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(id)}`), { signal })
  return parseResponse(response) as Promise<HybridJob>
}

export async function cancelHybridJob(id: string): Promise<HybridJob> {
  requireApi()
  const response = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(id)}/cancel`), { method: 'POST' })
  return parseResponse(response) as Promise<HybridJob>
}

function absoluteOrApiUrl(value: string): string {
  return /^https?:\/\//i.test(value) ? value : apiUrl(value)
}

export function hybridDownloadUrl(job: HybridJob): string | null {
  if (job.outputUrl) return absoluteOrApiUrl(job.outputUrl)
  if (job.downloadUrl && (hybridApiEnabled || vercelServerlessEnabled)) return absoluteOrApiUrl(job.downloadUrl)
  return null
}

export function hybridCaptionsUrl(job: HybridJob): string | null {
  if (!job.captionsUrl) return null
  if (hybridApiEnabled || vercelServerlessEnabled) return absoluteOrApiUrl(job.captionsUrl)
  return null
}

export async function waitForHybridJob(
  id: string,
  onUpdate: (job: HybridJob) => void,
  signal?: AbortSignal,
): Promise<HybridJob> {
  while (true) {
    if (signal?.aborted) throw new DOMException('Generation cancelled', 'AbortError')
    const job = await getHybridJob(id, signal)
    onUpdate(job)
    if (job.status === 'completed') return job
    if (job.status === 'failed' || job.status === 'canceled') {
      throw new Error(job.error || `Video generation ${job.status}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

export async function waitForAnalysis(
  id: string,
  onUpdate: (job: HybridJob) => void,
  signal?: AbortSignal,
): Promise<HybridJob> {
  const deadline = Date.now() + 5 * 60 * 1000
  while (true) {
    if (signal?.aborted) throw new DOMException('Analysis cancelled', 'AbortError')
    if (Date.now() > deadline) throw new Error('Analysis timed out; showing basic metadata instead')
    const job = await getHybridJob(id, signal)
    onUpdate(job)
    if (job.status === 'completed' && job.analysis) return job
    if (job.status === 'failed' || job.status === 'canceled') {
      throw new Error(job.error || `Page analysis ${job.status}`)
    }
    if (job.status === 'completed') throw new Error('Analysis finished without readable content')
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
}
