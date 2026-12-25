import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeUrl, parseJobInput, ValidationError } from '../src/validation.js'

test('normalizes URLs and rejects credentials', () => {
  assert.equal(normalizeUrl('example.com'), 'https://example.com/')
  assert.throws(() => normalizeUrl('https://user:pass@example.com'), ValidationError)
  assert.throws(() => normalizeUrl('file:///etc/passwd'), ValidationError)
})

test('validates hybrid job options', () => {
  const input = parseJobInput({ url: 'https://example.com', durationSec: 18, aiClips: true })
  assert.equal(input.options.durationSec, 18)
  assert.equal(input.options.aiClips, true)
  assert.equal(input.options.includeProfile, true)
  assert.equal(input.analysisJobId, null)
  assert.throws(() => parseJobInput({ url: 'https://example.com', durationSec: 2 }), ValidationError)
  assert.throws(() => parseJobInput({ url: 'https://example.com', analysisJobId: '../bad' }), ValidationError)
  assert.throws(() => parseJobInput({ url: 'https://example.com', includeProfile: 'yes' }), ValidationError)
})
