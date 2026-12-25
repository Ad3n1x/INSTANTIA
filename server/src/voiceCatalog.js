export const PHONON_VOICES = [
  { id: 'reuben', provider: 'phonon', voice: 'reuben', name: 'Reuben', description: 'Confident British English' },
  { id: 'easton', provider: 'phonon', voice: 'easton', name: 'Easton', description: 'Crisp American English' },
  { id: 'sterling', provider: 'phonon', voice: 'sterling', name: 'Sterling', description: 'Warm, energetic American English' },
  { id: 'zoey', provider: 'phonon', voice: 'zoey', name: 'Zoey', description: 'Playful American English' },
  { id: 'maeve', provider: 'phonon', voice: 'maeve', name: 'Maeve', description: 'Attentive British English' },
]

export const KOKORO_VOICES = [
  { id: 'kokoro:af_heart', provider: 'kokoro', voice: 'af_heart', name: 'Heart', description: 'Kokoro · warm American English' },
  { id: 'kokoro:af_bella', provider: 'kokoro', voice: 'af_bella', name: 'Bella', description: 'Kokoro · expressive American English' },
  { id: 'kokoro:af_nova', provider: 'kokoro', voice: 'af_nova', name: 'Nova', description: 'Kokoro · clear American English' },
  { id: 'kokoro:am_michael', provider: 'kokoro', voice: 'am_michael', name: 'Michael', description: 'Kokoro · calm American English' },
  { id: 'kokoro:am_fenrir', provider: 'kokoro', voice: 'am_fenrir', name: 'Fenrir', description: 'Kokoro · deep American English' },
  { id: 'kokoro:bf_emma', provider: 'kokoro', voice: 'bf_emma', name: 'Emma', description: 'Kokoro · British English' },
  { id: 'kokoro:bm_george', provider: 'kokoro', voice: 'bm_george', name: 'George', description: 'Kokoro · British English' },
  { id: 'kokoro:bm_fable', provider: 'kokoro', voice: 'bm_fable', name: 'Fable', description: 'Kokoro · narrative British English' },
]

export const STATIC_VOICES = [...PHONON_VOICES, ...KOKORO_VOICES]
const PHONON_IDS = new Set(PHONON_VOICES.map((voice) => voice.id))
const KOKORO_IDS = new Set(KOKORO_VOICES.map((voice) => voice.voice))
const ELEVENLABS_ID = /^[A-Za-z0-9_-]{1,128}$/
const MAX_ELEVENLABS_VOICES = 200

/** Accept the documented name and the existing Vercel variable alias. */
export function getElevenLabsApiKey(env = process.env) {
  const primary = env?.ELEVENLABS_API_KEY
  const alternate = env?.ELEVEN_LABS_API_KEY
  return (typeof primary === 'string' ? primary.trim() : '')
    || (typeof alternate === 'string' ? alternate.trim() : '')
}

/**
 * Parse a public voice selection without trusting a provider or model name.
 * Existing Phonon IDs remain valid so old queued jobs keep working.
 */
export function parseVoiceId(value) {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (!id || id.length > 160) return null
  if (PHONON_IDS.has(id)) return { id, provider: 'phonon', voice: id }
  if (id.startsWith('phonon:')) {
    const voice = id.slice('phonon:'.length)
    return PHONON_IDS.has(voice) ? { id: voice, provider: 'phonon', voice } : null
  }
  if (id.startsWith('kokoro:')) {
    const voice = id.slice('kokoro:'.length)
    return KOKORO_IDS.has(voice) ? { id, provider: 'kokoro', voice } : null
  }
  if (id.startsWith('elevenlabs:')) {
    const voice = id.slice('elevenlabs:'.length)
    return ELEVENLABS_ID.test(voice) ? { id, provider: 'elevenlabs', voice } : null
  }
  return null
}

export function isRemoteVoiceId(value) {
  const parsed = parseVoiceId(value)
  return parsed?.provider === 'kokoro' || parsed?.provider === 'elevenlabs'
}

function elevenLabsDescription(voice) {
  const labels = voice.labels && typeof voice.labels === 'object' ? voice.labels : {}
  const details = [labels.accent, labels.gender, labels.age]
    .filter((value) => typeof value === 'string' && value.trim())
    .map((value) => value.trim())
  return details.length ? `ElevenLabs · ${details.join(' · ')}` : 'ElevenLabs · cloud narration'
}

/**
 * Return local voices plus the voices available to the configured ElevenLabs
 * account. Failures are reported separately so local narration remains usable.
 */
export async function listVoiceCatalog({ fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const apiKey = getElevenLabsApiKey(env)
  const catalog = {
    voices: STATIC_VOICES.map((voice) => ({ ...voice })),
    elevenLabsConfigured: Boolean(apiKey),
    elevenLabsError: null,
    elevenLabsTruncated: false,
  }
  if (!catalog.elevenLabsConfigured) return catalog
  try {
    const response = await fetchImpl('https://api.elevenlabs.io/v1/voices', {
      headers: { accept: 'application/json', 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error(`ElevenLabs voices returned ${response.status}`)
    const data = await response.json()
    const voices = Array.isArray(data?.voices) ? data.voices : []
    const selected = voices
      .filter((voice) => voice && typeof voice.voice_id === 'string' && ELEVENLABS_ID.test(voice.voice_id))
      .slice(0, MAX_ELEVENLABS_VOICES)
      .map((voice) => ({
        id: `elevenlabs:${voice.voice_id}`,
        provider: 'elevenlabs',
        voice: voice.voice_id,
        name: typeof voice.name === 'string' && voice.name.trim() ? voice.name.trim().slice(0, 120) : voice.voice_id,
        description: elevenLabsDescription(voice),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
    catalog.voices.push(...selected)
    catalog.elevenLabsTruncated = voices.length > MAX_ELEVENLABS_VOICES
  } catch {
    // Do not leak the key or provider response into the public catalog.
    catalog.elevenLabsError = 'ElevenLabs voices are temporarily unavailable'
  }
  return catalog
}
