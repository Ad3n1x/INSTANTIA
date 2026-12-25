export interface HybridJob {
  id: string
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'canceled'
  stage: string
  progress: number
  error?: string
  size?: number
  mimeType?: string
  outputUrl?: string
  downloadUrl?: string | null
  captionsUrl?: string | null
}

export interface HybridJobInput {
  url: string
  template: string
  aspect: string
  durationSec: number
  aiClips: boolean
  narration: boolean
  music: boolean
}

const rawBase = (import.meta.env.VITE_API_URL || '').trim()
export const API_BASE_URL = rawBase.replace(/\/+$/, '')
export const hybridApiEnabled = Boolean(API_BASE_URL)

async function parseResponse(response: Response) {
  const data = await response.json().catch(() => ({})) as HybridJob & { error?: string }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`)
  return data
}

export async function createHybridJob(input: HybridJobInput): Promise<HybridJob> {
  if (!API_BASE_URL) throw new Error('Hybrid API is not configured')
  const response = await fetch(`${API_BASE_URL}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  return parseResponse(response) as Promise<HybridJob>
}

export async function getHybridJob(id: string, signal?: AbortSignal): Promise<HybridJob> {
  if (!API_BASE_URL) throw new Error('Hybrid API is not configured')
  const response = await fetch(`${API_BASE_URL}/api/jobs/${encodeURIComponent(id)}`, { signal })
  return parseResponse(response) as Promise<HybridJob>
}

export async function cancelHybridJob(id: string): Promise<HybridJob> {
  if (!API_BASE_URL) throw new Error('Hybrid API is not configured')
  const response = await fetch(`${API_BASE_URL}/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
  return parseResponse(response) as Promise<HybridJob>
}

export function hybridDownloadUrl(job: HybridJob): string | null {
  if (job.outputUrl) return job.outputUrl
  if (job.downloadUrl && API_BASE_URL) return `${API_BASE_URL}${job.downloadUrl}`
  return null
}

export function hybridCaptionsUrl(job: HybridJob): string | null {
  if (job.captionsUrl && API_BASE_URL) return `${API_BASE_URL}${job.captionsUrl}`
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
