import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

test('explorer panel renders captured viewports and website images', async (t) => {
  const server = await createServer({
    root: process.cwd(), logLevel: 'silent',
    server: { middlewareMode: true }, appType: 'custom',
  })
  t.after(() => server.close())
  const { default: ExplorerPanel } = await server.ssrLoadModule('/src/components/ExplorerPanel.tsx')
  const report = {
    mode: 'read-only', sourceUrl: 'https://example.com/', formSubmissions: 0, warnings: [],
    pages: [{
      id: 'page-1', url: 'https://example.com/', title: 'Example',
      screenshot: { url: '/api/jobs/demo/explorer/page-1' },
    }],
    intelligence: { images: ['https://example.com/hero.png'], observedFacts: [] },
    plan: { scenes: [{ id: 'hook', type: 'hook', title: 'Example', body: 'Body', narration: 'Body', duration: 6 }] },
  }
  const html = renderToStaticMarkup(React.createElement(ExplorerPanel, {
    url: 'https://example.com/',
    job: { id: 'demo', kind: 'explore', status: 'completed', stage: 'completed', progress: 100, report },
    busy: false, exploring: false, error: '', apiAvailable: true,
    onExplore() {}, onApply() {},
  }))
  assert.ok(html.includes('/api/jobs/demo/explorer/page-1'), 'captured viewport should have an image URL')
  assert.ok(html.includes('https://example.com/hero.png'), 'website image should have an image URL')
  assert.equal((html.match(/<img/g) || []).length, 2, 'both media items should be visible images, not text-only links')
})
