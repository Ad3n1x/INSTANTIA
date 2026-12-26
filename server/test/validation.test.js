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
  assert.equal(input.explorerJobId, null)
  assert.equal(parseJobInput({ url: 'https://example.com', explorerJobId: 'explorer-1' }).explorerJobId, 'explorer-1')
  assert.throws(() => parseJobInput({ url: 'https://example.com', analysisJobId: 'analysis-1', explorerJobId: 'explorer-1' }), /not both/)
  assert.throws(() => parseJobInput({ url: 'https://example.com', explorerJobId: '../bad' }), ValidationError)
  assert.throws(() => parseJobInput({ url: 'https://example.com', durationSec: 2 }), ValidationError)
  assert.throws(() => parseJobInput({ url: 'https://example.com', analysisJobId: '../bad' }), ValidationError)
  assert.throws(() => parseJobInput({ url: 'https://example.com', includeProfile: 'yes' }), ValidationError)
})

test('4:5 jobs use server-controlled portrait dimensions', () => {
  const input = parseJobInput({
    url: 'https://example.com', aspect: '4:5', durationSec: 6,
    scenes: [{ id: 'portrait', type: 'hook', title: 'Portrait', body: 'Portrait body', duration: 6, width: 1, height: 1 }],
  })
  assert.equal(input.options.aspect, '4:5')
  assert.equal(input.scenes[0].width, 1080)
  assert.equal(input.scenes[0].height, 1350)
  assert.throws(() => parseJobInput({ url: 'https://example.com', aspect: '21:9' }), /Unknown aspect ratio/)
})

test('edited storyboards are bounded and have exact server-controlled timing', () => {
  const input = parseJobInput({
    url: 'https://example.com', durationSec: 6,
    browserCapture: true,
    scenes: [{ id: 'opening', type: 'hook', title: 'Edited title', body: 'Edited body', duration: 6 }],
  })
  assert.equal(input.options.browserCapture, true)
  assert.equal(input.scenes[0].title, 'Edited title')
  assert.equal(input.scenes[0].width, 1280)
  assert.equal(input.scenes[0].height, 720)
  assert.throws(() => parseJobInput({
    url: 'https://example.com', durationSec: 6,
    scenes: [{ id: 'opening', duration: 5 }],
  }), /add up/)
  assert.throws(() => parseJobInput({
    url: 'https://example.com', durationSec: 6,
    scenes: [{ id: 'opening', duration: 6, image: 'https://user:pass@example.com/private.jpg' }],
  }), ValidationError)
})
