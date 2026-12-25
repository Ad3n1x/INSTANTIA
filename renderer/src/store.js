import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { get as getBlob, put as putBlob, issueSignedToken, presignUrl } from '@vercel/blob'

const ID_PATTERN = /^[A-Za-z0-9-]{1,100}$/
const signedUrlCache = new Map()
const SIGNED_URL_LIFETIME = 55 * 60 * 1000

/**
 * Function request tokens are request-scoped. Pass one explicitly when the
 * SDK's request context is not available (for example, a Pages Router handler).
 * Daemons and local development keep the SDK's environment/file discovery.
 */
function blobAuthOptions(oidcToken) {
  if (!oidcToken) return {}
  return {
    oidcToken,
    ...(process.env.BLOB_STORE_ID ? { storeId: process.env.BLOB_STORE_ID } : {}),
  }
}

function assertId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new Error('Invalid job id')
}

function isPreconditionError(error) {
  const status = Number(error?.statusCode || error?.status)
  return status === 412 || status === 409
    || /precondition|etag|conflict/i.test(String(error?.message || ''))
}

function revisionConflict() {
  const error = new Error('The stored job changed; retry with the latest revision')
  error.status = 409
  return error
}

function localRoot() {
  if (process.env.VERCEL_JOB_STORE_DIR) return path.resolve(process.env.VERCEL_JOB_STORE_DIR)
  // This fallback is only for local development. Deployed functions and
  // Daemons must use Blob so another process can read the same job. Daemons
  // receive VERCEL_REGION and a rotating OIDC token file, but not necessarily
  // the Function-only VERCEL/VERCEL_ENV variables.
  const deployed = Boolean(
    process.env.VERCEL || process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_ENV
    || process.env.VERCEL_REGION || process.env.VERCEL_OIDC_TOKEN_FILE
    || process.env.VERCEL_OIDC_TOKEN || process.env.BLOB_STORE_ID
    || process.env.BLOB_READ_WRITE_TOKEN,
  )
  if (!deployed) return path.resolve('.cache/vercel-jobs')
  return null
}

/**
 * Durable job state and artifact storage. Vercel deployments use one private
 * Blob store for JSON and artifacts; short-lived signed URLs authorize playback.
 * Local development uses a directory outside the repository's tracked files.
 */
export class VercelJobStore {
  constructor({ localDir = localRoot(), blob = null, prefix = 'jobs', signToken = issueSignedToken, signUrl = presignUrl, oidcToken, authOptions = blobAuthOptions(oidcToken) } = {}) {
    this.localDir = localDir ? path.resolve(localDir) : null
    this.blob = blob || { get: getBlob, put: putBlob }
    this.signToken = signToken
    this.signUrl = signUrl
    this.prefix = prefix
    this.authOptions = authOptions
    this.updateQueues = new Map()
  }

  get mode() { return this.localDir ? 'file' : 'blob' }

  async init() {
    if (this.localDir) await fs.mkdir(this.localDir, { recursive: true })
    else if (!process.env.BLOB_READ_WRITE_TOKEN && !this.authOptions.token
      && !process.env.VERCEL_OIDC_TOKEN && !process.env.VERCEL_OIDC_TOKEN_FILE
      && !this.authOptions.oidcToken && !process.env.BLOB_STORE_ID && !this.authOptions.storeId) {
      throw new Error('Connect a Vercel Blob store and configure BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID/OIDC before rendering')
    }
  }

  localPath(id, kind = 'job') {
    assertId(id)
    if (!this.localDir) throw new Error('Job storage is not configured')
    if (kind === 'job') return path.join(this.localDir, `${id}.json`)
    const extension = kind === 'video' ? 'mp4' : 'srt'
    return path.join(this.localDir, 'artifacts', `${id}.${extension}`)
  }

  async read(id) {
    assertId(id)
    await this.init()
    if (this.localDir) {
      try {
        return { job: JSON.parse(await fs.readFile(this.localPath(id), 'utf8')), etag: null }
      } catch (error) {
        if (error.code === 'ENOENT') return { job: null, etag: null }
        throw error
      }
    }
    const result = await this.blob.get(`${this.prefix}/${id}.json`, { access: 'private', useCache: false, ...this.authOptions })
    if (!result || result.statusCode !== 200 || !result.stream) return { job: null, etag: null }
    return {
      job: JSON.parse(await new Response(result.stream).text()),
      etag: result.etag || null,
    }
  }

  async get(id) {
    return (await this.read(id)).job
  }

  async writeJob(job) {
    assertId(job?.id)
    await this.init()
    const value = JSON.stringify(job)
    if (this.localDir) {
      const destination = this.localPath(job.id)
      await fs.mkdir(path.dirname(destination), { recursive: true })
      const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`
      try {
        await fs.writeFile(temporary, value)
        await fs.rename(temporary, destination)
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {})
      }
      return job
    }
    await this.blob.put(`${this.prefix}/${job.id}.json`, Buffer.from(value), {
      access: 'private', contentType: 'application/json', addRandomSuffix: false,
      allowOverwrite: true, cacheControlMaxAge: 60, ...this.authOptions,
    })
    return job
  }

  async put(job) {
    return this.writeJob(job)
  }

  nextJob(current, patch) {
    if (!current) return null
    // A late worker response must not resurrect a canceled or finished job.
    if (['canceled', 'completed', 'failed'].includes(current.status) && patch.status !== current.status) return current
    return { ...current, ...patch, updatedAt: new Date().toISOString() }
  }

  async serializeUpdate(id, operation) {
    const previous = this.updateQueues.get(id) || Promise.resolve()
    const run = previous.catch(() => {}).then(operation)
    this.updateQueues.set(id, run)
    try {
      return await run
    } finally {
      if (this.updateQueues.get(id) === run) this.updateQueues.delete(id)
    }
  }

  async updateLocal(id, patch) {
    const current = (await this.read(id)).job
    if (!current) return null
    const next = this.nextJob(current, patch)
    if (next === current) return current
    await this.writeJob(next)
    return next
  }

  async updateBlob(id, patch) {
    // Blob supports optimistic concurrency through ETags. Retry a conflicting
    // read so a cancellation or newer progress update is never overwritten.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { job: current, etag } = await this.read(id)
      if (!current) return null
      const next = this.nextJob(current, patch)
      if (next === current) return current
      if (!etag) throw new Error('Blob job updates require an ETag for optimistic concurrency')
      try {
        await this.blob.put(`${this.prefix}/${id}.json`, Buffer.from(JSON.stringify(next)), {
          access: 'private', contentType: 'application/json', addRandomSuffix: false,
          allowOverwrite: true, cacheControlMaxAge: 60, ifMatch: etag, ...this.authOptions,
        })
        return next
      } catch (error) {
        if (attempt === 2 || !isPreconditionError(error)) throw error
      }
    }
    throw new Error('Blob job update could not be completed')
  }

  async update(id, patch) {
    if (this.localDir) return this.serializeUpdate(id, () => this.updateLocal(id, patch))
    return this.updateBlob(id, patch)
  }

  /**
   * Advance a revisioned record only if the caller read that exact revision.
   * This is used for analysis receipts, where replaying an old cursor must not
   * silently overwrite a newer pagination batch.
   */
  async compareAndSwap(id, patch, expectedRevision) {
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new Error('Invalid job revision')
    if (this.localDir) {
      return this.serializeUpdate(id, async () => {
        const current = (await this.read(id)).job
        if (!current) return null
        if (current.revision !== expectedRevision) throw revisionConflict()
        const merged = this.nextJob(current, patch)
        if (merged === current) return current
        const next = { ...merged, revision: expectedRevision + 1 }
        await this.writeJob(next)
        return next
      })
    }
    const { job: current, etag } = await this.read(id)
    if (!current) return null
    if (current.revision !== expectedRevision || !etag) throw revisionConflict()
    const merged = this.nextJob(current, patch)
    if (merged === current) return current
    const next = { ...merged, revision: expectedRevision + 1 }
    try {
      await this.blob.put(`${this.prefix}/${id}.json`, Buffer.from(JSON.stringify(next)), {
        access: 'private', contentType: 'application/json', addRandomSuffix: false,
        allowOverwrite: true, cacheControlMaxAge: 60, ifMatch: etag, ...this.authOptions,
      })
      return next
    } catch (error) {
      if (isPreconditionError(error)) throw revisionConflict()
      throw error
    }
  }

  /** Save an MP4/SRT without buffering a large video through a Function response. */
  async saveArtifact(id, kind, filePath) {
    assertId(id)
    if (!['video', 'captions'].includes(kind)) throw new Error('Unknown artifact kind')
    const stat = await fs.stat(filePath)
    if (!stat.isFile() || stat.size === 0) throw new Error('Render artifact is empty')
    if (this.localDir) {
      const destination = this.localPath(id, kind)
      await fs.mkdir(path.dirname(destination), { recursive: true })
      await fs.copyFile(filePath, destination)
      return {
        url: kind === 'video' ? `/api/jobs/${id}/download` : `/api/jobs/${id}/captions`,
        downloadUrl: kind === 'video' ? `/api/jobs/${id}/download` : `/api/jobs/${id}/captions`,
        path: destination,
        size: stat.size,
      }
    }
    const extension = kind === 'video' ? 'mp4' : 'srt'
    const contentType = kind === 'video' ? 'video/mp4' : 'application/x-subrip'
    await this.blob.put(`renders/${id}/${kind}.${extension}`, createReadStream(filePath), {
      access: 'private', contentType, addRandomSuffix: false, allowOverwrite: true,
      multipart: true, cacheControlMaxAge: 86400, ...this.authOptions,
    })
    const url = `/api/jobs/${id}/${kind === 'video' ? 'download' : 'captions'}`
    return { url, downloadUrl: url, size: stat.size }
  }

  localExplorerPath(id, pageId) {
    assertId(id)
    assertId(pageId)
    if (!this.localDir) throw new Error('Job storage is not configured')
    return path.join(this.localDir, 'artifacts', 'explorer', id, `${pageId}.png`)
  }

  /** Persist one bounded viewport screenshot without putting image bytes in JSON. */
  async saveExplorerScreenshot(id, pageId, filePath) {
    assertId(id)
    assertId(pageId)
    const stat = await fs.stat(filePath)
    if (!stat.isFile() || stat.size === 0) throw new Error('Explorer screenshot is empty')
    const url = `/api/jobs/${id}/explorer/${pageId}`
    if (this.localDir) {
      const destination = this.localExplorerPath(id, pageId)
      await fs.mkdir(path.dirname(destination), { recursive: true })
      await fs.copyFile(filePath, destination)
      return { url, path: destination, size: stat.size }
    }
    await this.blob.put(`explorer/${id}/${pageId}.png`, createReadStream(filePath), {
      access: 'private', contentType: 'image/png', addRandomSuffix: false,
      allowOverwrite: true, multipart: true, cacheControlMaxAge: 86400, ...this.authOptions,
    })
    return { url, size: stat.size }
  }

  /** Issue a scoped URL for one explorer screenshot. */
  async signedExplorerUrl(id, pageId) {
    assertId(id)
    assertId(pageId)
    if (this.localDir) throw new Error('Signed URLs are only needed for Blob storage')
    const pathname = `explorer/${id}/${pageId}.png`
    const key = `explorer:${id}:${pageId}`
    const now = Date.now()
    const cached = signedUrlCache.get(key)
    if (cached && cached.expiresAt > now + 60_000) return cached.url
    const validUntil = now + SIGNED_URL_LIFETIME
    const token = await this.signToken({
      pathname, operations: ['get'], validUntil: now + 60 * 60 * 1000, ...this.authOptions,
    })
    const { presignedUrl } = await this.signUrl(token, {
      operation: 'get', pathname, access: 'private', validUntil, useCache: false,
    })
    if (signedUrlCache.size > 100) {
      for (const [cacheKey, value] of signedUrlCache) if (value.expiresAt <= now) signedUrlCache.delete(cacheKey)
      if (signedUrlCache.size > 100) signedUrlCache.clear()
    }
    signedUrlCache.set(key, { url: presignedUrl, expiresAt: validUntil })
    return presignedUrl
  }

  /** Issue a short-lived URL for one private artifact, never for the whole store. */
  async signedUrl(id, kind = 'video') {
    assertId(id)
    if (this.localDir) throw new Error('Signed URLs are only needed for Blob storage')
    if (!['video', 'captions'].includes(kind)) throw new Error('Unknown artifact kind')
    const extension = kind === 'video' ? 'mp4' : 'srt'
    const pathname = `renders/${id}/${kind}.${extension}`
    const key = `${id}:${kind}`
    const now = Date.now()
    const cached = signedUrlCache.get(key)
    if (cached && cached.expiresAt > now + 60_000) return cached.url
    const validUntil = now + SIGNED_URL_LIFETIME
    const token = await this.signToken({ pathname, operations: ['get'], validUntil: now + 60 * 60 * 1000, ...this.authOptions })
    const { presignedUrl } = await this.signUrl(token, {
      operation: 'get', pathname, access: 'private', validUntil, useCache: false,
    })
    if (signedUrlCache.size > 100) {
      for (const [cacheKey, value] of signedUrlCache) if (value.expiresAt <= now) signedUrlCache.delete(cacheKey)
      if (signedUrlCache.size > 100) signedUrlCache.clear()
    }
    signedUrlCache.set(key, { url: presignedUrl, expiresAt: validUntil })
    return presignedUrl
  }
}

export function createJobStore(options) {
  return new VercelJobStore(options)
}
