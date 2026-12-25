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

test('request OIDC credentials reach every Blob operation', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-request-oidc-'))
  const previousStoreId = process.env.BLOB_STORE_ID
  const previousToken = process.env.BLOB_READ_WRITE_TOKEN
  process.env.BLOB_STORE_ID = 'store_request_test'
  delete process.env.BLOB_READ_WRITE_TOKEN
  t.after(async () => {
    if (previousStoreId === undefined) delete process.env.BLOB_STORE_ID
    else process.env.BLOB_STORE_ID = previousStoreId
    if (previousToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN
    else process.env.BLOB_READ_WRITE_TOKEN = previousToken
    await fs.rm(directory, { recursive: true, force: true })
  })
  const artifact = path.join(directory, 'video.mp4')
  await fs.writeFile(artifact, 'test video bytes')
  const calls = []
  const store = new VercelJobStore({
    localDir: null,
    oidcToken: 'request-oidc-test',
    blob: {
      get: async (pathname, options) => {
        calls.push({ method: 'get', pathname, options })
        return null
      },
      put: async (pathname, body, options) => {
        if (body && typeof body !== 'string' && !Buffer.isBuffer(body)) {
          for await (const _chunk of body) { /* consume the upload stream */ }
        }
        calls.push({ method: 'put', pathname, options })
        return {}
      },
    },
    signToken: async (options) => {
      calls.push({ method: 'signToken', options })
      return { clientSigningToken: 'signing', delegationToken: 'delegation' }
    },
    signUrl: async () => ({ presignedUrl: 'https://signed.invalid/request-oidc' }),
  })

  await store.put({ id: 'request-oidc-job' })
  await store.get('request-oidc-job')
  await store.saveArtifact('request-oidc-job', 'video', artifact)
  await store.signedUrl('request-oidc-job')

  assert.deepEqual(calls.map((call) => call.method), ['put', 'get', 'put', 'signToken'])
  for (const call of calls) {
    assert.equal(call.options.oidcToken, 'request-oidc-test')
    assert.equal(call.options.storeId, 'store_request_test')
  }
})

test('explorer screenshots use private scoped paths and signed URLs', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'url2video-explorer-store-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const artifact = path.join(directory, 'page.png')
  await fs.writeFile(artifact, Buffer.from('png-test-bytes'))
  const writes = []
  const store = new VercelJobStore({
    localDir: null,
    blob: {
      put: async (pathname, stream, options) => {
        for await (const _chunk of stream) { /* consume the upload stream */ }
        writes.push({ pathname, options })
      },
    },
    signToken: async (options) => ({ ...options, token: 'delegation' }),
    signUrl: async (_token, options) => ({ presignedUrl: `https://signed.invalid/${options.pathname}` }),
  })
  const saved = await store.saveExplorerScreenshot('explorer-store-test', 'page-1', artifact)
  assert.equal(saved.url, '/api/jobs/explorer-store-test/explorer/page-1')
  assert.equal(writes[0].pathname, 'explorer/explorer-store-test/page-1.png')
  assert.equal(writes[0].options.access, 'private')
  const signed = await store.signedExplorerUrl('explorer-store-test', 'page-1')
  assert.match(signed, /explorer\/explorer-store-test\/page-1\.png/)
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
