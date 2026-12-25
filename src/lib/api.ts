import type { LinkMeta, PageAnalysis } from './urlTools'

export interface HybridJob {
  id: string
  kind?: 'render' | 'analysis'
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'canceled'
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
}

const rawBase = (import.meta.env.VITE_API_URL || '').trim()
const sameOriginApi = rawBase === 'same-origin' || rawBase === '/'
export const API_BASE_URL = sameOriginApi ? '' : rawBase.replace(/\/+$/, '')
export const hybridApiEnabled = Boolean(rawBase)

function apiUrl(path: string): string {
  return sameOriginApi ? path : `${API_BASE_URL}${path}`
}

function requireApi() {
  if (!hybridApiEnabled) throw new Error('Hybrid API is not configured')
}

async function parseResponse(response: Response) {
  const data = await response.json().catch(() => ({})) as HybridJob & { error?: string }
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

export async function createAnalysisJob(url: string, signal?: AbortSignal): Promise<HybridJob> {
  requireApi()
  const response = await fetch(apiUrl('/api/analyze'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, includeProfile: true }),
    signal,
  })
  return parseResponse(response) as Promise<HybridJob>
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

export function hybridDownloadUrl(job: HybridJob): string | null {
  if (job.outputUrl) return job.outputUrl
  if (job.downloadUrl && hybridApiEnabled) return apiUrl(job.downloadUrl)
  return null
}

export function hybridCaptionsUrl(job: HybridJob): string | null {
  if (job.captionsUrl && hybridApiEnabled) return apiUrl(job.captionsUrl)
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
    if (Date.now() > deadline) throw new Error('Page analysis timed out; showing basic metadata instead')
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
