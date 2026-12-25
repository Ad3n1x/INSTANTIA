import path from 'node:path'

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 8787),
  redisUrl: process.env.REDIS_URL || '',
  artifactDir: path.resolve(process.env.ARTIFACT_DIR || 'var/artifacts'),
  webOrigin: process.env.WEB_ORIGIN || '',
  workerToken: process.env.WORKER_TOKEN || '',
  // Local development remains usable without credentials. Production must
  // configure WORKER_TOKEN or explicitly opt into the local-only behavior.
  requireWorkerAuth: process.env.REQUIRE_WORKER_AUTH === '1' || process.env.NODE_ENV === 'production',
}
