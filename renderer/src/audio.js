export const AUDIO_SAMPLE_RATE = 24_000

function fitNarration(pcm, durationSec, sampleRate) {
  if (!pcm?.length) throw new Error('The server speech engine returned no audio')
  const targetLength = Math.max(1, Math.round(durationSec * sampleRate))
  if (pcm.length <= targetLength) {
    const padded = new Float32Array(targetLength)
    padded.set(pcm)
    return padded
  }
  const speed = pcm.length / targetLength
  const fitted = new Float32Array(targetLength)
  for (let index = 0; index < targetLength; index += 1) {
    const position = index * speed
    const left = Math.floor(position)
    const right = Math.min(pcm.length - 1, left + 1)
    const fraction = position - left
    fitted[index] = pcm[left] * (1 - fraction) + pcm[right] * fraction
  }
  return fitted
}

/** A quiet original ambient bed; no third-party music file is required. */
export function createMusic(durationSec, sampleRate = AUDIO_SAMPLE_RATE) {
  const length = Math.max(1, Math.round(durationSec * sampleRate))
  const data = new Float32Array(length)
  const chords = [
    [220.0, 277.18, 329.63],
    [196.0, 246.94, 293.66],
    [174.61, 220.0, 261.63],
    [196.0, 246.94, 329.63],
  ]
  const chordDuration = 4
  for (let index = 0; index < length; index += 1) {
    const time = index / sampleRate
    const chord = chords[Math.floor(time / chordDuration) % chords.length]
    const local = time % chordDuration
    const chordFade = Math.min(1, local / 0.45, (chordDuration - local) / 0.45)
    const globalFade = Math.min(1, time / 1.2, (durationSec - time) / 1.2)
    const pad = chord.reduce((sum, frequency) => sum + Math.sin(2 * Math.PI * frequency * time), 0) / chord.length
    const arpFrequency = chord[Math.floor(time * 2) % chord.length] * 2
    const arp = Math.sin(2 * Math.PI * arpFrequency * time) * (0.35 + 0.65 * Math.sin(2 * Math.PI * 2 * time) ** 2)
    data[index] = (pad * 0.055 + arp * 0.018) * Math.max(0, chordFade) * Math.max(0, globalFade)
  }
  return data
}

export function mixAudio({ narration = null, music = false, durationSec, sampleRate = AUDIO_SAMPLE_RATE }) {
  const length = Math.max(1, Math.round(durationSec * sampleRate))
  const narrationPcm = narration ? fitNarration(narration, durationSec, sampleRate) : null
  const musicPcm = music ? createMusic(durationSec, sampleRate) : null
  const mixed = new Float32Array(length)
  const musicGain = narrationPcm ? 0.22 : 0.42
  for (let index = 0; index < length; index += 1) {
    let sample = 0
    if (musicPcm && index < musicPcm.length) sample += musicPcm[index] * musicGain
    if (narrationPcm && index < narrationPcm.length) sample += narrationPcm[index]
    mixed[index] = Math.max(-1, Math.min(1, sample * 0.9))
  }
  return mixed
}

/** Encode mono float PCM as a 16-bit PCM WAV buffer. */
export function encodeWav(pcm, sampleRate = AUDIO_SAMPLE_RATE) {
  const dataSize = pcm.length * 2
  const output = Buffer.alloc(44 + dataSize)
  output.write('RIFF', 0, 'ascii')
  output.writeUInt32LE(36 + dataSize, 4)
  output.write('WAVE', 8, 'ascii')
  output.write('fmt ', 12, 'ascii')
  output.writeUInt32LE(16, 16)
  output.writeUInt16LE(1, 20)
  output.writeUInt16LE(1, 22)
  output.writeUInt32LE(sampleRate, 24)
  output.writeUInt32LE(sampleRate * 2, 28)
  output.writeUInt16LE(2, 32)
  output.writeUInt16LE(16, 34)
  output.write('data', 36, 'ascii')
  output.writeUInt32LE(dataSize, 40)
  for (let index = 0; index < pcm.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, pcm[index])) * 0x7fff
    output.writeInt16LE(Math.round(sample), 44 + index * 2)
  }
  return output
}
