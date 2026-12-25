import { randomUUID } from 'node:crypto'
import { ValidationError } from './validation.js'

const ID_PATTERN = /^[A-Za-z0-9-]{1,100}$/
const CURSOR_PATTERN = /^([A-Za-z0-9-]{1,100})\.([1-9][0-9]{0,9})$/

function receiptError(message, status = 400) {
  const error = new ValidationError(message)
  error.status = status
  return error
}

function sameHttpUrl(left, right) {
  try {
    const a = new URL(left)
    const b = new URL(right)
    return ['http:', 'https:'].includes(a.protocol) && a.protocol === b.protocol
      && !a.username && !a.password && !b.username && !b.password && a.href === b.href
  } catch {
    return false
  }
}

function validRecord(record, url) {
  return record && record.kind === 'analysis' && record.analysisOnly === true
    && typeof record.id === 'string' && ID_PATTERN.test(record.id)
    && Number.isInteger(record.revision) && record.revision > 0
    && typeof record.done === 'boolean' && typeof record.url === 'string'
    && record.url === url && record.state && typeof record.state === 'object'
    && record.state.url === url && typeof record.state.finalUrl === 'string'
    && record.state.analysis && typeof record.state.analysis === 'object'
    && sameHttpUrl(record.state.analysis.sourceUrl, record.state.finalUrl)
    && ((record.done && record.status === 'completed') || (!record.done && record.status === 'processing'))
}

export function analysisCursor(record) {
  return `${record.id}.${record.revision}`
}

export function parseAnalysisCursor(cursor) {
  if (typeof cursor !== 'string') throw receiptError('Invalid analysis receipt')
  const match = CURSOR_PATTERN.exec(cursor)
  if (!match) throw receiptError('Invalid analysis receipt; start analysis again')
  return { id: match[1], revision: Number(match[2]) }
}

/** Persist the complete server-side state, not a browser-editable analysis blob. */
export async function createAnalysisReceipt(store, result, url) {
  const now = new Date().toISOString()
  const record = {
    id: randomUUID(), kind: 'analysis', analysisOnly: true,
    status: result.done ? 'completed' : 'processing',
    stage: result.done ? 'analysis_complete' : 'analyzing_page',
    progress: result.done ? 100 : 20,
    url, done: result.done, revision: 1,
    analysis: result.state.analysis, state: result.state,
    createdAt: now, updatedAt: now,
  }
  await store.put(record)
  return record
}

export async function readAnalysisReceipt(store, cursor, url, { mode = 'resume' } = {}) {
  let id = cursor
  let revision = null
  if (mode === 'resume') {
    ({ id, revision } = parseAnalysisCursor(cursor))
  } else if (typeof cursor !== 'string' || !ID_PATTERN.test(cursor)) {
    throw receiptError('Invalid analysis receipt')
  }
  const record = await store.get(id)
  if (!validRecord(record, url)) throw receiptError('Analysis receipt is not available for this URL')
  if (revision !== null && record.revision !== revision) {
    throw receiptError('Analysis receipt changed; restart analysis pagination', 409)
  }
  if (mode === 'render' && !record.done) {
    throw receiptError('Analysis is not complete; finish pagination before rendering', 409)
  }
  return record
}

/** Advance one receipt atomically; stale cursor revisions fail closed. */
export async function updateAnalysisReceipt(store, record, result) {
  if (!validRecord(record, record.url) || record.done) {
    throw receiptError('Analysis receipt is no longer active', 409)
  }
  if (result.state.url !== record.url) throw receiptError('Analysis receipt URL changed')
  const now = new Date().toISOString()
  const updated = await store.compareAndSwap(record.id, {
    status: result.done ? 'completed' : 'processing',
    stage: result.done ? 'analysis_complete' : 'analyzing_page',
    progress: result.done ? 100 : Math.min(95, 20 + result.state.analysis.pagesRead * 5),
    done: result.done, analysis: result.state.analysis, state: result.state, updatedAt: now,
  }, record.revision)
  if (!updated) throw receiptError('Analysis receipt is no longer available', 409)
  return updated
}
