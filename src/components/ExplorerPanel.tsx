import { useEffect, useState } from 'react'
import { ExternalLink, Globe, Image as ImageIcon, Loader2, MousePointerClick, Sparkles } from 'lucide-react'
import { apiUrl } from '../lib/api'
import { explorerSceneCount, type ExplorerJob } from '../lib/explorer'

interface ExplorerPanelProps {
  url: string
  job: ExplorerJob | null
  busy: boolean
  exploring: boolean
  error: string
  apiAvailable: boolean
  onExplore: () => void
  onApply: () => void
}

interface ExplorerImageProps {
  src: string
  alt: string
  className?: string
}

function mediaUrl(value: string): string {
  return /^https?:\/\//i.test(value) ? value : apiUrl(value)
}

function ExplorerImage({ src, alt, className = '' }: ExplorerImageProps) {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [src])
  if (failed) {
    return <span className={`explorer-image-fallback ${className}`}><ImageIcon size={18} /> Preview unavailable</span>
  }
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  )
}

const STATUS_LABELS: Record<string, string> = {
  queued: 'Waiting for the bounded explorer',
  processing: 'Capturing public pages',
  failed: 'Exploration failed',
  canceled: 'Exploration canceled',
  completed: 'Evidence ready for review',
}

export default function ExplorerPanel({
  url, job, busy, exploring, error, apiAvailable, onExplore, onApply,
}: ExplorerPanelProps) {
  const report = job?.status === 'completed' ? job.report : null
  const sceneCount = explorerSceneCount(report)
  const websiteImages = report && Array.isArray(report.intelligence?.images)
    ? report.intelligence.images.slice(0, 6)
    : []
  return (
    <section className="explorer-panel" aria-labelledby="explorer-title">
      <div className="explorer-panel-head">
        <div>
          <h3 id="explorer-title"><Globe size={17} /> Website explorer</h3>
          <p>Read a bounded public journey on the requested website and review the evidence before editing a storyboard.</p>
        </div>
        <span className="mode-badge">Read only · no forms</span>
      </div>
      <div className="explorer-actions">
        <button type="button" className="btn-ghost" onClick={onExplore} disabled={busy || !url.trim()}>
          {exploring
            ? <><Loader2 size={15} className="spinner" /> Exploring…</>
            : job && (job.status === 'queued' || job.status === 'processing')
              ? <><MousePointerClick size={15} /> Check exploration again</>
              : <><MousePointerClick size={15} /> Explore this URL</>}
        </button>
        {!apiAvailable && <span className="field-hint">The explorer job requires a runtime with the Vercel Queue and CPU Daemon. Browser rendering remains available without it.</span>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {job && (
        <div className="analysis-status explorer-status" role="status">
          {job.status === 'processing' || job.status === 'queued' ? <Loader2 size={15} className="spinner" /> : <Sparkles size={15} />}
          {STATUS_LABELS[job.status] || job.stage} · {Math.round(job.progress || 0)}%
          {job.error && <span> — {job.error}</span>}
        </div>
      )}
      {report && (
        <div className="explorer-report">
          <div className="explorer-summary">
            <strong>{report.intelligence?.title || report.sourceUrl || 'Website exploration'}</strong>
            <span>{report.pages.length} {report.pages.length === 1 ? 'page' : 'pages'} captured · 0 form submissions</span>
            {Array.isArray(report.intelligence?.observedFacts) && report.intelligence.observedFacts.length > 0 && (
              <ul>
                {report.intelligence.observedFacts.slice(0, 4).map((fact, index) => <li key={`${fact.sourceUrl || 'fact'}-${index}`}>{fact.text}</li>)}
              </ul>
            )}
          </div>
          {report.warnings?.length > 0 && <div className="warning">{report.warnings.join(' ')}</div>}
          {websiteImages.length > 0 && (
            <div className="explorer-website-images">
              <div className="explorer-media-label"><ImageIcon size={14} /> Images found on the website</div>
              <div className="explorer-image-grid">
                {websiteImages.map((image, index) => (
                  <div className="explorer-image-card" key={`${image}-${index}`}>
                    <ExplorerImage src={mediaUrl(image)} alt={`Website image ${index + 1}`} className="explorer-source-image" />
                    <a href={mediaUrl(image)} target="_blank" rel="noreferrer">Open original <ExternalLink size={11} /></a>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="explorer-pages">
            {report.pages.map((page) => {
              const screenshot = page.screenshot?.url ? mediaUrl(page.screenshot.url) : null
              return (
                <article className="explorer-page" key={page.id}>
                  <div className="explorer-page-head">
                    <strong>{page.title || page.url}</strong>
                    <span>depth {page.depth || 0}</span>
                  </div>
                  <a href={page.url} target="_blank" rel="noreferrer">{page.url} <ExternalLink size={12} /></a>
                  {page.headings?.length ? <p>{page.headings.slice(0, 3).join(' · ')}</p> : null}
                  {screenshot ? (
                    <figure className="explorer-capture">
                      <ExplorerImage src={screenshot} alt={`Captured viewport of ${page.title || page.url}`} className="explorer-capture-image" />
                      <figcaption><a href={screenshot} target="_blank" rel="noreferrer">Open full-size capture <ExternalLink size={11} /></a></figcaption>
                    </figure>
                  ) : <div className="explorer-capture-empty"><ImageIcon size={15} /> No viewport image was saved</div>}
                </article>
              )
            })}
          </div>
          <button type="button" className="btn-primary explorer-apply" onClick={onApply} disabled={busy || sceneCount === 0}>
            <Sparkles size={15} /> Use evidence in storyboard
          </button>
          <div className="field-hint">Audience and selling points are not inferred. Review every scene before rendering.</div>
        </div>
      )}
    </section>
  )
}
