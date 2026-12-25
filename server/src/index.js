import { createApp } from './app.js'
import { config } from './config.js'
import { JobStore } from './store.js'

const store = new JobStore(config.redisUrl)
await store.init()
const app = createApp({ store })
const server = app.listen(config.port, config.host, () => {
  console.log(`URL2VIDEO API listening on ${config.host}:${config.port} (${store.mode} queue)`)
})

async function shutdown() {
  server.close(async () => {
    await store.close()
    process.exit(0)
  })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
