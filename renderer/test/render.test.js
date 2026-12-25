import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { renderCpuJob } from '../src/render.js'
import { VercelJobStore } from '../src/store.js'

const canRender = Boolean(process.env.FFMPEG_BIN) && existsSync(new URL('../../public/phonon/model.q8.gguf', import.meta.url))

test('edited storyboard plans drive the real FFmpeg render', { skip: process.env.FFMPEG_BIN ? false : 'set FFMPEG_BIN to run' }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-storyboard-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const store = new VercelJobStore({ localDir: directory })
  const scene = (id, title, duration) => ({
    id, type: 'text', title, body: `${title} body`, narration: '', prompt: '', image: null,
    duration, width: 320, height: 180,
  })
  const job = {
    id: 'render-storyboard', kind: 'render', status: 'processing', url: 'https://example.com',
    meta: { url: 'https://example.com', hostname: 'example.com', title: 'Edited storyboard' },
    options: { template: 'cinematic', aspect: '16:9', durationSec: 6, narration: false, music: false, aiClips: false },
    plan: { scenes: [scene('opening', 'Edited opening', 2), scene('closing', 'Edited closing', 4)] },
    analysis: null, script: '', voice: 'reuben',
  }
  await store.put(job)
  const result = await renderCpuJob(job, { store })
  assert.equal(result.status, 'completed')
  assert.equal(result.plan.scenes[0].title, 'Edited opening')
  assert.equal(result.plan.scenes.reduce((sum, item) => sum + item.duration, 0), 6)
  const decoded = spawnSync(process.env.FFMPEG_BIN, ['-v', 'error', '-i', result.outputPath, '-f', 'null', '-'], { encoding: 'utf8' })
  assert.equal(decoded.status, 0, decoded.stderr)
})

test('real CPU render produces a decodable MP4 and SRT', { skip: canRender ? false : 'set FFMPEG_BIN and Phonon assets to run' }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-render-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const store = new VercelJobStore({ localDir: directory })
  const job = {
    id: 'render-integration', kind: 'render', status: 'processing', url: 'https://example.com',
    meta: { url: 'https://example.com', hostname: 'example.com', title: 'CPU integration', description: 'A real server render test', image: null },
    options: { template: 'cinematic', aspect: '16:9', durationSec: 6, narration: true, music: true, aiClips: false },
    analysis: null, script: 'Welcome to the Vercel CPU renderer. This video is encoded on the server.', voice: 'reuben',
  }
  await store.put(job)
  const result = await renderCpuJob(job, { store })
  assert.equal(result.status, 'completed')
  assert.ok(result.size > 1000)
  const video = await fs.readFile(result.outputPath)
  assert.equal(video.toString('ascii', 4, 8), 'ftyp')
  const decoded = spawnSync(process.env.FFMPEG_BIN, ['-v', 'error', '-i', result.outputPath, '-f', 'null', '-'], { encoding: 'utf8' })
  assert.equal(decoded.status, 0, decoded.stderr)
  const audio = spawnSync(process.env.FFMPEG_BIN, ['-v', 'error', '-i', result.outputPath, '-map', '0:a:0', '-f', 'null', '-'], { encoding: 'utf8' })
  assert.equal(audio.status, 0, audio.stderr)
  assert.match(await fs.readFile(result.captionsPath, 'utf8'), /CPU renderer/)
})
