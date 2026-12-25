import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createJobStore, VercelJobStore } from '../src/store.js'

test('a Daemon region selects durable Blob storage instead of ephemeral files', (t) => {
  const names = [
    'VERCEL_JOB_STORE_DIR', 'VERCEL', 'VERCEL_DEPLOYMENT_ID', 'VERCEL_ENV',
    'VERCEL_OIDC_TOKEN_FILE', 'VERCEL_OIDC_TOKEN', 'VERCEL_REGION',
    'BLOB_STORE_ID', 'BLOB_READ_WRITE_TOKEN',
  ]
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  for (const name of names) delete process.env[name]
  t.after(() => {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  })
  assert.equal(createJobStore().mode, 'file')
  process.env.VERCEL_REGION = 'iad1'
  const store = createJobStore()
  assert.equal(store.mode, 'blob')
  assert.equal(store.localDir, null)
  delete process.env.VERCEL_REGION
  process.env.BLOB_STORE_ID = 'store_test'
  assert.equal(createJobStore().mode, 'blob')
})

test('private artifacts use scoped signed URLs and reuse them until expiry', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-store-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const previousToken = process.env.BLOB_READ_WRITE_TOKEN
  process.env.BLOB_READ_WRITE_TOKEN = 'test-only-token'
  t.after(() => {
    if (previousToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN
    else process.env.BLOB_READ_WRITE_TOKEN = previousToken
  })
  const artifact = path.join(directory, 'video.mp4')
  await fs.writeFile(artifact, Buffer.from('not-a-real-video-but-a-nonempty-test-artifact'))
  const writes = []
  const store = new VercelJobStore({
    localDir: null,
    prefix: `test-${Date.now()}`,
    blob: {
      get: async () => null,
      put: async (pathname, stream, options) => {
        for await (const _chunk of stream) { /* consume the upload stream */ }
        writes.push({ pathname, options })
        return { url: 'https://private.invalid/artifact', downloadUrl: 'https://private.invalid/artifact' }
      },
    },
    signToken: async (options) => ({ ...options, token: 'delegation' }),
    signUrl: async (_token, options) => {
      assert.equal(options.useCache, false)
      return { presignedUrl: `https://signed.invalid/${options.pathname}?operation=get` }
    },
  })
  const saved = await store.saveArtifact('signed-store-test', 'video', artifact)
  assert.equal(saved.url, '/api/jobs/signed-store-test/download')
  assert.equal(writes[0].options.access, 'private')
  assert.equal(writes[0].pathname, 'renders/signed-store-test/video.mp4')
  let tokenCalls = 0
  const originalSignToken = store.signToken
  store.signToken = async (options) => { tokenCalls += 1; return originalSignToken(options) }
  const first = await store.signedUrl('signed-store-test', 'video')
  const second = await store.signedUrl('signed-store-test', 'video')
  assert.equal(first, second)
  assert.match(first, /renders\/signed-store-test\/video\.mp4/)
  assert.equal(tokenCalls, 1)
})
