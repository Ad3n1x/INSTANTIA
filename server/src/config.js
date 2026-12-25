import path from 'node:path'

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 8787),
  redisUrl: process.env.REDIS_URL || '',
  artifactDir: path.resolve(process.env.ARTIFACT_DIR || 'var/artifacts'),
  webOrigin: process.env.WEB_ORIGIN || '',
  workerToken: process.env.WORKER_TOKEN || '',
}
