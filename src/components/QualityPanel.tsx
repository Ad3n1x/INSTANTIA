import { AlertTriangle, CheckCircle2, ShieldCheck, Sparkles } from 'lucide-react'
import type { CreativeVariation, QualityReport } from '../lib/quality'

interface QualityPanelProps {
  report: QualityReport
  variations: CreativeVariation[]
  busy: boolean
  onApply: (variation: CreativeVariation) => void
}

const SEVERITY_LABELS = {
  critical: 'Blocking',
  warning: 'Review',
  info: 'Note',
} as const

export default function QualityPanel({ report, variations, busy, onApply }: QualityPanelProps) {
  const summary = report.blocking
    ? `${report.criticalCount} blocking ${report.criticalCount === 1 ? 'issue' : 'issues'}`
    : report.warningCount > 0
      ? `${report.warningCount} ${report.warningCount === 1 ? 'review' : 'reviews'}`
      : 'No deterministic issues'
  return (
    <details className="quality-panel">
      <summary>
        <span><ShieldCheck size={15} /> Pre-render QA</span>
        <span className={`quality-summary ${report.blocking ? 'blocking' : ''}`}>{summary}</span>
      </summary>
      <div className="quality-body">
        <p className="field-hint">
          Heuristic storyboard checks only. Visual quality, media rights, and narration/caption synchronization still require human review.
        </p>
        {report.issues.length === 0 ? (
          <div className="qa-clear"><CheckCircle2 size={15} /> No deterministic issues found. Human visual and audio review is still required.</div>
        ) : (
          <ul className="qa-issues">
            {report.issues.map((issue, index) => (
              <li className={`qa-issue ${issue.severity}`} key={`${issue.code}-${issue.sceneId || 'timeline'}-${index}`}>
                <div>
                  <strong>{issue.severity === 'critical' ? <AlertTriangle size={13} /> : <ShieldCheck size={13} />}</strong>
                  <span>{SEVERITY_LABELS[issue.severity]}</span>
                </div>
                <strong>{issue.title}</strong>
                <p>{issue.evidence}</p>
                <small>{issue.recommendation}</small>
              </li>
            ))}
          </ul>
        )}
        {variations.length > 0 && (
          <div className="variation-section">
            <div className="variation-title"><Sparkles size={14} /> Safe creative variations</div>
            <p className="field-hint">Snapshots preserve narration and factual content. Apply one, then review it before export.</p>
            <div className="variation-grid">
              {variations.map((variation) => (
                <article className="variation-card" key={variation.id}>
                  <strong>{variation.name}</strong>
                  <span>{variation.kind === 'pacing' ? 'Pacing' : 'Visual style'}</span>
                  <p>{variation.description}</p>
                  <button type="button" className="btn-ghost" disabled={busy} onClick={() => onApply(variation)}>Use variation</button>
                </article>
              ))}
            </div>
          </div>
        )}
      </div>
    </details>
  )
}
