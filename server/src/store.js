import Redis from 'ioredis'
import { randomUUID } from 'node:crypto'

const JOB_PREFIX = 'url2video:job:'
const QUEUE_KEY = 'url2video:queue'
const PROCESSING_KEY = 'url2video:processing'
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'canceled'])
const DEFAULT_PROCESSING_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_MAX_ATTEMPTS = 3

function positiveInteger(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function isTerminal(status) {
  return TERMINAL_STATUSES.has(status)
}

// Redis scripts keep the queue entry, job state, and claim ownership in one
// atomic operation. The processing hash stores claim tokens, not just IDs, so
// a late worker cannot acknowledge a newer worker's claim.
const CLAIM_SCRIPT = `
local id = redis.call('LPOP', KEYS[1])
if not id then return nil end
local raw = redis.call('GET', '${JOB_PREFIX}' .. id)
if not raw then
  redis.call('HDEL', KEYS[2], id)
  return {id, 'missing'}
end
local job = cjson.decode(raw)
local status = job['status'] or ''
if status == 'completed' or status == 'failed' or status == 'canceled' then
  redis.call('HDEL', KEYS[2], id)
  return {id, 'terminal'}
end
local owner = redis.call('HGET', KEYS[2], id)
local now = tonumber(ARGV[3])
local claimedAt = tonumber(job['claimedAtMs'] or 0)
local timeout = tonumber(ARGV[4])
if owner and status == 'processing' and (job['claimToken'] or '') == owner and claimedAt > 0 and now - claimedAt <= timeout then
  return {id, 'active'}
end
if owner then redis.call('HDEL', KEYS[2], id) end
job['status'] = 'processing'
job['stage'] = 'claimed'
job['progress'] = 1
job['attempts'] = tonumber(job['attempts'] or 0) + 1
job['claimedAtMs'] = now
job['claimedAt'] = ARGV[2]
job['claimToken'] = ARGV[1]
job['error'] = nil
redis.call('SET', '${JOB_PREFIX}' .. id, cjson.encode(job))
redis.call('HSET', KEYS[2], id, ARGV[1])
return {id, 'claimed', cjson.encode(job)}
`

const RECOVER_SCRIPT = `
local id = ARGV[1]
local expectedToken = ARGV[2]
local owner = redis.call('HGET', KEYS[2], id)
if not owner then return {id, 'none'} end
if expectedToken ~= '' and owner ~= expectedToken then return {id, 'none'} end
local raw = redis.call('GET', '${JOB_PREFIX}' .. id)
if not raw then
  redis.call('HDEL', KEYS[2], id)
  return {id, 'missing'}
end
local job = cjson.decode(raw)
local status = job['status'] or ''
if status == 'completed' or status == 'failed' or status == 'canceled' then
  redis.call('HDEL', KEYS[2], id)
  return {id, 'terminal'}
end
local now = tonumber(ARGV[3])
local claimedAt = tonumber(job['claimedAtMs'] or 0)
local timeout = tonumber(ARGV[4])
if timeout >= 0 and status == 'processing' and (job['claimToken'] or '') == owner and claimedAt > 0 and now - claimedAt <= timeout then
  return {id, 'fresh'}
end
redis.call('HDEL', KEYS[2], id)
job['status'] = 'queued'
job['stage'] = 'queued'
job['progress'] = 0
job['error'] = ARGV[5]
job['claimToken'] = nil
job['claimedAt'] = nil
job['claimedAtMs'] = nil
redis.call('SET', '${JOB_PREFIX}' .. id, cjson.encode(job))
redis.call('LREM', KEYS[1], 0, id)
redis.call('RPUSH', KEYS[1], id)
return {id, 'requeued', cjson.encode(job)}
`

const UPDATE_SCRIPT = `
local id = ARGV[1]
local token = ARGV[2]
local raw = redis.call('GET', '${JOB_PREFIX}' .. id)
if not raw then return nil end
local current = cjson.decode(raw)
local patch = cjson.decode(ARGV[3])
local status = current['status'] or ''
if token ~= '' then
  local currentToken = current['claimToken'] or ''
  if currentToken ~= '' and currentToken ~= token then
    return {'fenced', cjson.encode(current)}
  end
  if status ~= 'processing' and not ((status == 'completed' or status == 'failed' or status == 'canceled') and patch['status'] == status) then
    return {'fenced', cjson.encode(current)}
  end
end
if (status == 'completed' or status == 'failed' or status == 'canceled') and patch['status'] ~= status then
  return {'terminal', cjson.encode(current)}
end
for key, value in pairs(patch) do
  if key ~= 'claimToken' and key ~= 'claimedAtMs' and key ~= 'claimedAt' then current[key] = value end
end
current['updatedAt'] = ARGV[4]
local nextStatus = current['status'] or ''
if nextStatus == 'completed' or nextStatus == 'failed' or nextStatus == 'canceled' then
  redis.call('HDEL', KEYS[2], id)
elseif token ~= '' then
  redis.call('HSET', KEYS[2], id, token)
end
redis.call('SET', '${JOB_PREFIX}' .. id, cjson.encode(current))
return {'ok', cjson.encode(current)}
`

const RETRY_SCRIPT = `
local id = ARGV[1]
local token = ARGV[2]
local raw = redis.call('GET', '${JOB_PREFIX}' .. id)
if not raw then return nil end
local job = cjson.decode(raw)
local status = job['status'] or ''
if status == 'completed' or status == 'failed' or status == 'canceled' then
  redis.call('HDEL', KEYS[2], id)
  return {'terminal', cjson.encode(job)}
end
if token ~= '' and (status ~= 'processing' or (job['claimToken'] or '') ~= token) then
  return {'fenced', cjson.encode(job)}
end
local attempts = tonumber(job['attempts'] or 0)
if attempts >= tonumber(ARGV[3]) then
  job['status'] = 'failed'
  job['stage'] = 'failed'
  job['progress'] = 0
  job['error'] = ARGV[4]
  redis.call('HDEL', KEYS[2], id)
else
  job['status'] = 'queued'
  job['stage'] = 'queued'
  job['progress'] = 0
  job['error'] = ARGV[4]
  job['claimToken'] = nil
  job['claimedAt'] = nil
  job['claimedAtMs'] = nil
  redis.call('HDEL', KEYS[2], id)
  redis.call('LREM', KEYS[1], 0, id)
  redis.call('RPUSH', KEYS[1], id)
end
job['updatedAt'] = ARGV[5]
redis.call('SET', '${JOB_PREFIX}' .. id, cjson.encode(job))
return {'ok', cjson.encode(job)}
`

const ENQUEUE_SCRIPT = `
local id = ARGV[1]
if redis.call('HGET', KEYS[2], id) then return 0 end
redis.call('LREM', KEYS[1], 0, id)
redis.call('RPUSH', KEYS[1], id)
return 1
`

/**
 * Durable Redis job state with atomic, recoverable worker claims.
 * Memory mode intentionally implements the same lifecycle for local tests.
 */
export class JobStore {
  constructor(redisUrl = '', {
    processingTimeoutMs = positiveInteger(process.env.JOB_PROCESSING_TIMEOUT_MS, DEFAULT_PROCESSING_TIMEOUT_MS),
    maxAttempts = positiveInteger(process.env.JOB_MAX_ATTEMPTS, DEFAULT_MAX_ATTEMPTS),
    now = () => Date.now(),
  } = {}) {
    this.redis = redisUrl ? new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 }) : null
    this.jobs = new Map()
    this.queue = []
    this.processing = new Map()
    this.processingTimeoutMs = processingTimeoutMs
    this.maxAttempts = maxAttempts
    this.now = now
  }

  get mode() { return this.redis ? 'redis' : 'memory' }

  async init() {
    if (this.redis && this.redis.status === 'wait') await this.redis.connect()
    await this.recoverStale()
  }

  async create(job) {
    const value = { attempts: 0, ...job }
    if (this.redis) await this.redis.set(JOB_PREFIX + job.id, JSON.stringify(value))
    else this.jobs.set(job.id, structuredClone(value))
    return value
  }

  async enqueue(job) {
    if (this.redis) {
      await this.redis.eval(ENQUEUE_SCRIPT, 2, QUEUE_KEY, PROCESSING_KEY, job.id)
      return
    }
    if (this.processing.has(job.id)) return
    this.queue = this.queue.filter((id) => id !== job.id)
    this.queue.push(job.id)
  }

  async get(id) {
    const raw = this.redis ? await this.redis.get(JOB_PREFIX + id) : this.jobs.get(id)
    if (!raw) return null
    return typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw)
  }

  async update(id, patch, { claimToken = '' } = {}) {
    if (this.redis) {
      const result = await this.redis.eval(
        UPDATE_SCRIPT, 2, QUEUE_KEY, PROCESSING_KEY,
        id, claimToken, JSON.stringify(patch), new Date().toISOString(),
      )
      if (!result) return null
      return JSON.parse(result[1])
    }

    const current = await this.get(id)
    if (!current) return null
    if (claimToken) {
      if (current.claimToken && current.claimToken !== claimToken) return current
      if (current.status !== 'processing' && !(isTerminal(current.status) && patch.status === current.status)) return current
    }
    if (isTerminal(current.status) && patch.status !== current.status) return current
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() }
    // Progress updates retain the claim metadata; only claim/requeue paths
    // explicitly replace or clear it.
    if (patch.claimToken === undefined) next.claimToken = current.claimToken
    if (patch.claimedAt === undefined) next.claimedAt = current.claimedAt
    if (patch.claimedAtMs === undefined) next.claimedAtMs = current.claimedAtMs
    if (claimToken && next.status === 'processing') next.claimToken = claimToken
    if (isTerminal(next.status)) this.processing.delete(id)
    else if (claimToken && next.status === 'processing') this.processing.set(id, { token: claimToken, claimedAt: this.now() })
    this.jobs.set(id, next)
    return next
  }

  async recoverStale() {
    if (this.redis) {
      const entries = await this.redis.hgetall(PROCESSING_KEY)
      for (const [id, token] of Object.entries(entries)) {
        await this.redis.eval(
          RECOVER_SCRIPT, 2, QUEUE_KEY, PROCESSING_KEY,
          id, token, String(this.now()), String(this.processingTimeoutMs), 'Worker recovery requeued an interrupted job',
        )
      }
      return
    }
    for (const [id, claim] of [...this.processing.entries()]) {
      const job = await this.get(id)
      if (!job || isTerminal(job.status)) {
        if (this.processing.get(id)?.token === claim.token) this.processing.delete(id)
        continue
      }
      const fresh = job.status === 'processing' && job.claimedAtMs > 0
        && this.now() - job.claimedAtMs <= this.processingTimeoutMs
      if (fresh && job.claimToken === claim.token) continue
      // Do not remove a newer claim that replaced this snapshot while awaiting I/O.
      if (this.processing.get(id)?.token !== claim.token) continue
      this.processing.delete(id)
      await this.requeue(id, 'Worker recovery requeued an interrupted job', { claimToken: claim.token, recover: true })
    }
  }

  async requeue(id, reason, { claimToken = '', recover = false } = {}) {
    if (this.redis) {
      const result = await this.redis.eval(
        RECOVER_SCRIPT, 2, QUEUE_KEY, PROCESSING_KEY,
        id, claimToken, String(this.now()), '-1', reason,
      )
      if (!result) return null
      return JSON.parse(result[2] || result[1])
    }
    const current = await this.get(id)
    if (!current || isTerminal(current.status)) {
      this.processing.delete(id)
      return current
    }
    if (!recover && claimToken && current.claimToken !== claimToken) return current
    if (recover && this.processing.has(id) && current.claimToken !== this.processing.get(id).token) return current
    const next = {
      ...current, status: 'queued', stage: 'queued', progress: 0, error: String(reason).slice(0, 1000),
      updatedAt: new Date().toISOString(),
    }
    delete next.claimToken
    delete next.claimedAt
    delete next.claimedAtMs
    this.processing.delete(id)
    this.jobs.set(id, next)
    this.queue = this.queue.filter((queuedId) => queuedId !== id)
    this.queue.push(id)
    return next
  }

  async claim() {
    // A crashed worker leaves no queue entry; recover those claims before
    // polling so they become eligible again without an API restart.
    await this.recoverStale()
    if (this.redis) {
      while (true) {
        const token = randomUUID()
        const result = await this.redis.eval(
          CLAIM_SCRIPT, 2, QUEUE_KEY, PROCESSING_KEY,
          token, new Date().toISOString(), String(this.now()), String(this.processingTimeoutMs),
        )
        if (!result) return null
        if (result[1] === 'claimed') return JSON.parse(result[2])
      }
    }

    while (true) {
      const id = this.queue.shift()
      if (!id) return null
      const job = await this.get(id)
      if (!job || isTerminal(job.status)) {
        this.processing.delete(id)
        continue
      }
      const existing = this.processing.get(id)
      if (job.status === 'processing') {
        if (existing && job.claimToken === existing.token && job.claimedAtMs > 0 && this.now() - job.claimedAtMs <= this.processingTimeoutMs) continue
        await this.requeue(id, 'Worker recovery requeued an interrupted job', { recover: true })
        continue
      }
      const token = randomUUID()
      const claimed = await this.update(id, {
        status: 'processing', stage: 'claimed', progress: 1,
        attempts: (Number(job.attempts) || 0) + 1,
        claimedAt: new Date().toISOString(), claimedAtMs: this.now(), error: null,
      })
      if (claimed?.status === 'processing') {
        claimed.claimToken = token
        claimed.claimedAtMs = this.now()
        this.processing.set(id, { token, claimedAt: claimed.claimedAtMs })
        this.jobs.set(id, claimed)
        return claimed
      }
      this.processing.delete(id)
    }
  }

  async retry(id, error = 'Render failed; retrying', { claimToken = '' } = {}) {
    const message = String(error || 'Render failed').slice(0, 1000)
    if (this.redis) {
      const result = await this.redis.eval(
        RETRY_SCRIPT, 2, QUEUE_KEY, PROCESSING_KEY,
        id, claimToken, String(this.maxAttempts), message, new Date().toISOString(),
      )
      if (!result) return null
      return JSON.parse(result[1])
    }
    const current = await this.get(id)
    if (!current) return null
    if (isTerminal(current.status)) {
      this.processing.delete(id)
      return current
    }
    if (claimToken && (current.status !== 'processing' || current.claimToken !== claimToken)) return current
    if ((Number(current.attempts) || 0) >= this.maxAttempts) {
      const failed = { ...current, status: 'failed', stage: 'failed', progress: 0, error: message, updatedAt: new Date().toISOString() }
      delete failed.claimToken
      delete failed.claimedAt
      delete failed.claimedAtMs
      this.processing.delete(id)
      this.jobs.set(id, failed)
      return failed
    }
    return this.requeue(id, message, { claimToken })
  }

  async close() {
    if (this.redis) await this.redis.quit()
  }
}
