export type VoiceProvider = 'phonon' | 'kokoro' | 'elevenlabs'

export interface VoiceOption {
  id: NarrationVoiceId
  provider: VoiceProvider
  voice: string
  name: string
  description: string
}

export const PHONON_VOICES = [
  { id: 'reuben', provider: 'phonon', voice: 'reuben', name: 'Reuben', description: 'Confident British English' },
  { id: 'easton', provider: 'phonon', voice: 'easton', name: 'Easton', description: 'Crisp American English' },
  { id: 'sterling', provider: 'phonon', voice: 'sterling', name: 'Sterling', description: 'Warm, energetic American English' },
  { id: 'zoey', provider: 'phonon', voice: 'zoey', name: 'Zoey', description: 'Playful American English' },
  { id: 'maeve', provider: 'phonon', voice: 'maeve', name: 'Maeve', description: 'Attentive British English' },
] as const

export const KOKORO_VOICES = [
  { id: 'kokoro:af_heart', provider: 'kokoro', voice: 'af_heart', name: 'Heart', description: 'Kokoro · warm American English' },
  { id: 'kokoro:af_bella', provider: 'kokoro', voice: 'af_bella', name: 'Bella', description: 'Kokoro · expressive American English' },
  { id: 'kokoro:af_nova', provider: 'kokoro', voice: 'af_nova', name: 'Nova', description: 'Kokoro · clear American English' },
  { id: 'kokoro:am_michael', provider: 'kokoro', voice: 'am_michael', name: 'Michael', description: 'Kokoro · calm American English' },
  { id: 'kokoro:am_fenrir', provider: 'kokoro', voice: 'am_fenrir', name: 'Fenrir', description: 'Kokoro · deep American English' },
  { id: 'kokoro:bf_emma', provider: 'kokoro', voice: 'bf_emma', name: 'Emma', description: 'Kokoro · British English' },
  { id: 'kokoro:bm_george', provider: 'kokoro', voice: 'bm_george', name: 'George', description: 'Kokoro · British English' },
  { id: 'kokoro:bm_fable', provider: 'kokoro', voice: 'bm_fable', name: 'Fable', description: 'Kokoro · narrative British English' },
] as const

export type PhononVoiceId = typeof PHONON_VOICES[number]['id']
export type KokoroVoiceId = typeof KOKORO_VOICES[number]['voice']
export type NarrationVoiceId = PhononVoiceId | `kokoro:${KokoroVoiceId}` | `elevenlabs:${string}`

export const VOICE_GROUPS = [
  { id: 'phonon', label: 'Phonon · on-device', voices: PHONON_VOICES },
  { id: 'kokoro', label: 'Kokoro · open source', voices: KOKORO_VOICES },
] as const

export const STATIC_VOICE_OPTIONS: VoiceOption[] = [
  ...PHONON_VOICES.map((voice) => ({ ...voice })),
  ...KOKORO_VOICES.map((voice) => ({ ...voice })),
]

export function isPhononVoiceId(value: string): value is PhononVoiceId {
  return PHONON_VOICES.some((voice) => voice.id === value)
}

export function isRemoteVoiceId(value: string): boolean {
  return value.startsWith('kokoro:') || value.startsWith('elevenlabs:')
}
