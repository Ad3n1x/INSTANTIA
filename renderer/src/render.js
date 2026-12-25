import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { buildPlan } from './plan.js'
import { createAss, createSrt, defaultScript, normalizeScript } from './script.js'
import { encodeWav, mixAudio, AUDIO_SAMPLE_RATE } from './audio.js'
import { prepareScenes } from './visuals.js'
import { abortError, synthesizeSpeech } from './speech.js'

const FPS = 30

async function ffmpegBinary() {
  if (process.env.FFMPEG_BIN || process.env.FFMPEG_PATH) return process.env.FFMPEG_BIN || process.env.FFMPEG_PATH
  // The Daemon image installs FFmpeg at /usr/bin/ffmpeg. Local tests can set
  // FFMPEG_BIN explicitly; no browser or GPU encoder is involved.
  return 'ffmpeg'
}

function fontDirectory() {
  if (process.env.FFMPEG_FONT_DIR) return process.env.FFMPEG_FONT_DIR
  for (const candidate of [
    '/usr/share/fonts/truetype/dejavu',
    path.resolve('renderer/assets/fonts'),
    path.resolve('assets/fonts'),
  ]) if (existsSync(candidate)) return candidate
  return path.resolve('renderer/assets/fonts')
}

function concatQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

async function writeConcat(directory, scenes) {
  const file = path.join(directory, 'scenes.txt')
  const lines = []
  for (const scene of scenes) {
    lines.push(`file ${concatQuote(scene.path)}`)
    lines.push(`duration ${scene.duration}`)
  }
  // The concat demuxer needs the final image repeated to honor its duration.
  lines.push(`file ${concatQuote(scenes[scenes.length - 1].path)}`)
  await fs.writeFile(file, `${lines.join('\n')}\n`)
  return file
}

async function runFfmpeg(binary, args, { signal, shouldCancel } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let settled = false
    let monitor = null
    const finish = (error) => {
      if (settled) return
      settled = true
      if (monitor) clearInterval(monitor)
      signal?.removeEventListener('abort', cancel)
      if (error) reject(error)
      else resolve()
    }
    const cancel = () => {
      child.kill('SIGKILL')
      finish(abortError())
    }
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-16_000)
    })
    child.on('error', (error) => finish(new Error(`Could not start FFmpeg: ${error.message}`)))
    child.on('close', (code) => {
      if (code === 0) finish()
      else if (signal?.aborted) finish(abortError())
      else finish(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-3000)}`))
    })
    signal?.addEventListener('abort', cancel, { once: true })
    if (shouldCancel) {
      monitor = setInterval(async () => {
        try { if (await shouldCancel()) cancel() } catch { /* the next stage will report the error */ }
      }, 500)
      monitor.unref?.()
    }
    if (signal?.aborted) cancel()
  })
}

async function report(callback, stage, progress, extra = {}) {
  if (callback) await callback({ stage, progress, ...extra })
}

/**
 * Render a complete CPU job. Source images are optional; every scene has a
 * designed placeholder fallback. Narration and music are synthesized/mixed on
 * the server before FFmpeg encodes H.264/AAC into a fast-start MP4.
 */
export async function renderCpuJob(job, {
  store = null,
  signal,
  shouldCancel,
  onProgress,
  cleanup = true,
} = {}) {
  if (!job?.id || !job.meta || !job.options) throw new Error('Invalid render job')
  const options = { ...job.options, aiClips: false }
  const durationSec = Number(options.durationSec)
  if (!Number.isFinite(durationSec) || durationSec < 6 || durationSec > 60) throw new Error('Invalid render duration')
  const script = normalizeScript(job.script, defaultScript(job.meta, durationSec, job.analysis))
  const voice = job.voice || 'reuben'
  const warnings = []
  if (job.options.aiClips) warnings.push('Wan2.2 AI clips require a GPU worker; this Vercel CPU render uses source images and placeholders instead.')
  if (job.analysis?.profile && job.analysis.profile.complete === false) {
    warnings.push('Profile coverage is incomplete; some public posts may be missing from this render.')
  }
  const plan = Array.isArray(job.plan?.scenes) && job.plan.scenes.length
    ? job.plan
    : buildPlan(job.meta, options, job.analysis)
  if (!plan.scenes.length) throw new Error('The storyboard has no scenes')
  const width = plan.scenes[0].width
  const height = plan.scenes[0].height
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-cpu-'))
  try {
    const checkCancelled = async () => {
      if (signal?.aborted || await shouldCancel?.()) throw abortError()
    }
    await checkCancelled()
    await report(onProgress, 'generating_visuals', 8)
    const scenes = await prepareScenes(plan, job.meta, job.analysis, directory, {
      template: options.template, signal,
      browserCapture: Boolean(options.browserCapture),
      captureUrl: options.browserCapture ? (job.meta.url || job.analysis?.sourceUrl) : null,
      onProgress: (fraction) => report(onProgress, 'generating_visuals', 8 + fraction * 17),
    })
    warnings.push(...scenes.warnings)
    const concat = await writeConcat(directory, plan.scenes.map((scene, index) => ({
      path: scenes.paths[index], duration: scene.duration,
    })))
    await checkCancelled()

    let narration = null
    let sampleRate = AUDIO_SAMPLE_RATE
    if (options.narration) {
      await report(onProgress, 'loading_voice', 30)
      const speech = await synthesizeSpeech(script, {
        voice, signal,
        onProgress: ({ stage }) => report(onProgress, stage, 38),
      })
      narration = speech.pcm
      sampleRate = speech.sampleRate || AUDIO_SAMPLE_RATE
    }
    await checkCancelled()
    await report(onProgress, options.narration ? 'creating_music' : 'writing_captions', 58)
    const pcm = mixAudio({
      narration, music: Boolean(options.music), durationSec, sampleRate,
    })
    const audioPath = path.join(directory, 'audio.wav')
    const srtPath = path.join(directory, 'captions.srt')
    const assPath = path.join(directory, 'captions.ass')
    await fs.writeFile(audioPath, encodeWav(pcm, sampleRate))
    await fs.writeFile(srtPath, createSrt(script, durationSec))
    await fs.writeFile(assPath, createAss(script, durationSec, width, height))

    await checkCancelled()
    await report(onProgress, 'encoding_mp4', 68)
    const outputPath = path.join(directory, 'video.mp4')
    // A bounded CPU zoom/pan gives static captures and source images a real
    // cinematic camera move. zoompan is deliberately clamped to zoom >= 1.
    const camera = `zoompan=z='1.0+0.06*(0.5+0.5*sin(on/45))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${width}x${height}:fps=${FPS}`
    const filter = `fps=${FPS},scale=${width}:${height}:flags=lanczos,${camera},format=yuv420p,ass=${assPath}:fontsdir=${fontDirectory()}`
    const args = [
      '-hide_banner', '-loglevel', 'warning', '-y',
      '-f', 'concat', '-safe', '0', '-i', concat,
      '-i', audioPath,
      '-map', '0:v:0', '-map', '1:a:0',
      '-vf', filter,
      '-t', String(durationSec), '-r', String(FPS),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-threads', '2',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
      '-movflags', '+faststart', outputPath,
    ]
    await runFfmpeg(await ffmpegBinary(), args, { signal, shouldCancel })
    await checkCancelled()
    const stat = await fs.stat(outputPath)
    if (!stat.size) throw new Error('FFmpeg produced an empty MP4')
    await report(onProgress, 'completed', 96)

    let artifact = { url: outputPath, downloadUrl: outputPath, size: stat.size }
    let captions = { url: srtPath, downloadUrl: srtPath, size: (await fs.stat(srtPath)).size }
    if (store) {
      artifact = await store.saveArtifact(job.id, 'video', outputPath)
      captions = await store.saveArtifact(job.id, 'captions', srtPath)
    }
    const patch = {
      status: 'completed', stage: 'completed', progress: 100,
      outputUrl: artifact.url, downloadUrl: artifact.downloadUrl,
      captionsUrl: captions.url, size: artifact.size, mimeType: 'video/mp4',
      warnings: [...new Set(warnings)],
    }
    if (artifact.path) patch.outputPath = artifact.path
    if (captions.path) patch.captionsPath = captions.path
    if (store) await store.update(job.id, patch)
    return { ...job, ...patch, plan, script, warnings: patch.warnings }
  } finally {
    // Without a durable store the caller receives the temporary artifact paths;
    // the Daemon always has a store and cleans its scratch directory.
    if (cleanup && store) await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}
