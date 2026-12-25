import Redis from 'ioredis'

const JOB_PREFIX = 'url2video:job:'
const QUEUE_KEY = 'url2video:queue'

/** Redis is used in production; the memory store keeps local tests simple. */
export class JobStore {
  constructor(redisUrl = '') {
    this.redis = redisUrl ? new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 }) : null
    this.jobs = new Map()
    this.queue = []
  }

  get mode() { return this.redis ? 'redis' : 'memory' }

  async init() {
    if (this.redis && this.redis.status === 'wait') await this.redis.connect()
  }

  async create(job) {
    if (this.redis) await this.redis.set(JOB_PREFIX + job.id, JSON.stringify(job))
    else this.jobs.set(job.id, structuredClone(job))
    return job
  }

  async enqueue(job) {
    if (this.redis) await this.redis.rpush(QUEUE_KEY, job.id)
    else this.queue.push(job.id)
  }

  async get(id) {
    const raw = this.redis ? await this.redis.get(JOB_PREFIX + id) : this.jobs.get(id)
    if (!raw) return null
    return typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw)
  }

  async update(id, patch) {
    const current = await this.get(id)
    if (!current) return null
    // A late worker response must not resurrect a job the user canceled.
    if (current.status === 'canceled' && patch.status !== 'canceled') return current
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() }
    if (this.redis) await this.redis.set(JOB_PREFIX + id, JSON.stringify(next))
    else this.jobs.set(id, next)
    return next
  }

  async claim() {
    while (true) {
      const id = this.redis ? await this.redis.lpop(QUEUE_KEY) : this.queue.shift()
      if (!id) return null
      const job = await this.get(id)
      if (!job || job.status === 'canceled') continue
      return this.update(id, { status: 'processing', stage: 'claimed', progress: 1 })
    }
  }

  async close() {
    if (this.redis) await this.redis.quit()
  }
}
