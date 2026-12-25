import { apiUrl } from './api'
import type { NarrationVoiceId, VoiceOption } from './voices'

export interface VoiceCatalogResponse {
  voices: VoiceOption[]
  elevenLabsConfigured: boolean
  elevenLabsError: string | null
  elevenLabsTruncated: boolean
}

async function responseError(response: Response, fallback: string): Promise<Error> {
  const data = await response.json().catch(() => null) as { error?: string } | null
  return new Error(data?.error || `${fallback} (${response.status})`)
}

export async function fetchVoiceCatalog(signal?: AbortSignal): Promise<VoiceCatalogResponse> {
  const response = await fetch(apiUrl('/api/voices'), { signal })
  if (!response.ok) throw await responseError(response, 'Voice catalog is unavailable')
  return await response.json() as VoiceCatalogResponse
}

/** Fetch a server-synthesized WAV; the API key never enters this bundle. */
export async function fetchRemoteSpeech(
  text: string,
  voice: NarrationVoiceId,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(apiUrl('/api/speech'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, voice }),
    signal,
  })
  if (!response.ok) throw await responseError(response, 'Speech synthesis is unavailable')
  return response.arrayBuffer()
}
