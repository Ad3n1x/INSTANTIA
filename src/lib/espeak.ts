import espeakWasmUrl from 'espeak-ng/dist/espeak-ng.wasm?url'

interface EspeakModule {
  FS: {
    readFile(path: string): Uint8Array
  }
}

type EspeakFactory = (options: {
  arguments: string[]
  wasmBinary: ArrayBuffer
}) => Promise<EspeakModule>

export interface SpeechPcm {
  pcm: Float32Array
  sampleRate: number
}

/** Decode the mono PCM WAV emitted by the self-contained eSpeak build. */
export function decodeWav(bytes: Uint8Array): SpeechPcm {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 44 || view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
    throw new Error('The compatibility voice returned an invalid WAV file')
  }
  let offset = 12
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let data: Uint8Array | null = null
  while (offset + 8 <= bytes.length) {
    const id = view.getUint32(offset, false)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + size > bytes.length) break
    if (id === 0x666d7420 && size >= 16) {
      channels = view.getUint16(start + 2, true)
      sampleRate = view.getUint32(start + 4, true)
      bitsPerSample = view.getUint16(start + 14, true)
    } else if (id === 0x64617461) {
      data = bytes.subarray(start, start + size)
    }
    offset = start + size + (size % 2)
  }
  if (!data || channels !== 1 || bitsPerSample !== 16 || sampleRate <= 0) {
    throw new Error('The compatibility voice returned an unsupported WAV format')
  }
  const pcm = new Float32Array(data.length / 2)
  for (let index = 0; index < pcm.length; index += 1) {
    pcm[index] = view.getInt16(data.byteOffset + index * 2, true) / 32768
  }
  return { pcm, sampleRate }
}

export function resample(pcm: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (inputRate === outputRate) return pcm
  const length = Math.max(1, Math.round((pcm.length / inputRate) * outputRate))
  const output = new Float32Array(length)
  const ratio = inputRate / outputRate
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio
    const left = Math.min(pcm.length - 1, Math.floor(position))
    const right = Math.min(pcm.length - 1, left + 1)
    const fraction = position - left
    output[index] = pcm[left] * (1 - fraction) + pcm[right] * fraction
  }
  return output
}

/**
 * Offline fallback for browsers where the neural model cannot be downloaded.
 * The WASM and its language data are shipped by the npm dependency, not fetched
 * from a third-party model host at render time.
 */
export async function synthesizeCompatibilitySpeech(text: string): Promise<SpeechPcm> {
  const [{ default: createEspeak }, wasmResponse] = await Promise.all([
    import('espeak-ng'),
    fetch(espeakWasmUrl),
  ])
  if (!wasmResponse.ok) throw new Error('The compatibility voice could not be loaded')
  const wasmBinary = await wasmResponse.arrayBuffer()
  const filename = 'narration.wav'
  const instance = await (createEspeak as EspeakFactory)({
    arguments: ['-v', 'en-us', '-s', '165', '-w', filename, text],
    wasmBinary,
  })
  const wav = instance.FS.readFile(`/${filename}`)
  const decoded = decodeWav(wav)
  return { pcm: resample(decoded.pcm, decoded.sampleRate, 24000), sampleRate: 24000 }
}
