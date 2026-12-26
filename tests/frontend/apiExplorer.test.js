import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

test('Analyze resumes a retained explorer job without creating or cancelling it', async (t) => {
  const previous = {
    VITE_VERCEL: process.env.VITE_VERCEL,
    VITE_API_URL: process.env.VITE_API_URL,
  }
  process.env.VITE_VERCEL = '1'
  process.env.VITE_API_URL = 'same-origin'
  const server = await createServer({
    root: process.cwd(), logLevel: 'silent',
    server: { middlewareMode: true }, appType: 'custom',
  })
  const originalFetch = globalThis.fetch
  t.after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  const { createExploredAnalysisJob } = await server.ssrLoadModule('/src/lib/api.ts')
  const url = 'https://example.com/'
  const processing = {
    id: 'explorer-retained', kind: 'explore', url, status: 'processing',
    stage: 'exploring', progress: 40, input: { mode: 'read-only' }, report: null,
  }
  const completed = {
    ...processing,
    status: 'completed', stage: 'completed', progress: 100,
    report: {
      mode: 'read-only', sourceUrl: url,
      pages: [{ id: 'page-1', url, title: 'Example', headings: ['Public heading'] }],
      intelligence: {
        sourceUrl: url, title: 'Example', description: 'Public evidence',
        observedFacts: [], images: [], assumptions: [],
      },
      plan: { scenes: [] }, formSubmissions: 0, warnings: [],
    },
  }
  const calls = []
  let completedImmediately = false
  globalThis.fetch = async (input, init = {}) => {
    const method = init.method || 'GET'
    const path = String(input)
    calls.push({ method, path })
    if (method === 'GET' && path === '/api/jobs/explorer-retained') {
      return jsonResponse(completedImmediately || calls.length > 1 ? completed : processing)
    }
    throw new Error(`Unexpected request: ${method} ${path}`)
  }

  const updates = []
  const result = await createExploredAnalysisJob(
    url, undefined, (update) => updates.push(update), '16:9', 'explorer-retained',
  )
  assert.equal(result.id, 'explorer-retained')
  assert.equal(result.analysisJobId, null)
  assert.equal(result.explorerJobId, 'explorer-retained')
  assert.equal(result.analysis.title, 'Example')
  assert.equal(updates.at(-1).explorerJob.status, 'completed')
  assert.deepEqual(calls, [
    { method: 'GET', path: '/api/jobs/explorer-retained' },
    { method: 'GET', path: '/api/jobs/explorer-retained' },
  ])

  // If the job completed before this retry's first read, use that report
  // directly rather than rejecting it or publishing another exploration.
  completedImmediately = true
  calls.length = 0
  updates.length = 0
  const completedResult = await createExploredAnalysisJob(
    url, undefined, (update) => updates.push(update), '16:9', 'explorer-retained',
  )
  assert.equal(completedResult.analysisJobId, null)
  assert.equal(completedResult.explorerJobId, 'explorer-retained')
  assert.equal(completedResult.analysis.title, 'Example')
  assert.equal(updates.at(-1).explorerJob.status, 'completed')
  assert.deepEqual(calls, [
    { method: 'GET', path: '/api/jobs/explorer-retained' },
  ])
})
