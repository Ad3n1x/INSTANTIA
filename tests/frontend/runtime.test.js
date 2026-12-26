import test from 'node:test'
import assert from 'node:assert/strict'
import { canUseVercelCpu } from '../../src/lib/runtime.ts'

test('Vercel rendering fails closed without an explicit Daemon capability', () => {
  assert.equal(canUseVercelCpu(null), false)
  assert.equal(canUseVercelCpu({ ok: true }), false)
  assert.equal(canUseVercelCpu({ ok: true, cpuDaemonSupported: false }), false)
  assert.equal(canUseVercelCpu({ ok: false, cpuDaemonSupported: true }), false)
  assert.equal(canUseVercelCpu({ ok: true, cpuDaemonSupported: true }), true)
})
