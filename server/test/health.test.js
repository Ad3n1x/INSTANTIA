import test from 'node:test'
import assert from 'node:assert/strict'
import { cpuDaemonSupported } from '../../api/health.js'

test('Vercel CPU Daemon support follows the runtime instead of the build flag', () => {
  assert.equal(cpuDaemonSupported('production', ''), true)
  assert.equal(cpuDaemonSupported('preview', ''), false)
  assert.equal(cpuDaemonSupported('development', ''), false)
  assert.equal(cpuDaemonSupported('local', ''), false)
  assert.equal(cpuDaemonSupported('custom-staging', ''), true)
  assert.equal(cpuDaemonSupported('preview', '1'), false)
  assert.equal(cpuDaemonSupported('production', '1'), true)
  assert.equal(cpuDaemonSupported('production', '0'), false)
})
