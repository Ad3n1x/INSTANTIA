import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Clapperboard, Link2, Loader2, Play, Download, ExternalLink,
  Sparkles, Clock, MonitorSmartphone, History, Trash2, Film,
  Youtube, FileText, Globe, Video, Zap, MousePointerClick,
} from 'lucide-react'
import {
  fetchMeta, normalizeUrl, youtubeEmbed, type LinkMeta,
} from './lib/urlTools'
import {
  TEMPLATES, ASPECTS, generateVideo, type TemplateId, type AspectId,
} from './lib/videoEngine'
import {
  createHybridJob, hybridApiEnabled, hybridCaptionsUrl, hybridDownloadUrl, waitForHybridJob,
} from './lib/api'

const EXAMPLES = [
  { label: 'YouTube video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  { label: 'Wikipedia article', url: 'https://en.wikipedia.org/wiki/Artificial_intelligence' },
  { label: 'News site', url: 'https://www.bbc.com/news' },
  { label: 'Blog post', url: 'https://dev.to' },
  { label: 'Product page', url: 'https://www.apple.com/iphone/' },
]

interface HistoryItem {
  url: string
  title: string
  kindLabel: string
  template: string
  aspect: string
  duration: number
  createdAt: number
}

const LS_KEY = 'url2video-history'

function loadHistory(): HistoryItem[] {
  try {
    const raw = localStorage.getItem(LS_KEY)
    return raw ? (JSON.parse(raw) as HistoryItem[]) : []
  } catch {
    return []
  }
}

type Phase = 'idle' | 'loading-meta' | 'ready' | 'generating' | 'done' | 'error'

const STAGE_LABELS: Record<string, string> = {
  queued: 'Waiting for a render worker',
  claimed: 'Render worker claimed the job',
  preparing: 'Preparing the storyboard',
  generating_visuals: 'Preparing visual assets',
  generating_ai_clip: 'Generating AI video clips on the GPU',
  writing_captions: 'Writing captions',
  synthesizing_narration: 'Synthesizing narration',
  rendering_motion_graphics: 'Rendering HyperFrames motion graphics',
  encoding_mp4: 'Encoding the final MP4',
  rendering_browser: 'Rendering the browser fallback',
  completed: 'Video ready',
  failed: 'Render failed',
  canceled: 'Render canceled',
}

export default function App() {
  const [input, setInput] = useState('')
  const [meta, setMeta] = useState<LinkMeta | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [templateId, setTemplateId] = useState<TemplateId>('cinematic')
  const [aspect, setAspect] = useState<AspectId>('16:9')
  const [duration, setDuration] = useState(18)
  const [aiClips, setAiClips] = useState(true)
  const [narration, setNarration] = useState(true)
  const [music, setMusic] = useState(false)
  const [progress, setProgress] = useState(0)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [videoSize, setVideoSize] = useState(0)
  const [outputFormat, setOutputFormat] = useState<'mp4' | 'webm'>('webm')
  const [captionsUrl, setCaptionsUrl] = useState<string | null>(null)
  const [stage, setStage] = useState('queued')
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory)
  const inputRef = useRef<HTMLInputElement>(null)
  const generationController = useRef<AbortController | null>(null)

  const template = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0]
  const busy = phase === 'loading-meta' || phase === 'generating'

  useEffect(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(history.slice(0, 24))) } catch { /* ignore */ }
  }, [history])

  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => () => generationController.current?.abort(), [])

  const analyze = useCallback(async (raw: string) => {
    const url = normalizeUrl(raw)
    if (!url) {
      setError('That doesn’t look like a valid URL. Try pasting a full link like https://example.com')
      setPhase('error')
      return
    }
    setError('')
    setPhase('loading-meta')
    setVideoUrl(null)
    try {
      const m = await fetchMeta(url)
      setMeta(m)
      setPhase('ready')
    } catch {
      setError('Could not read that link. Check the URL and try again.')
      setPhase('error')
    }
  }, [])

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!busy) void analyze(input)
  }

  const completeGeneration = (url: string, size: number, format: 'mp4' | 'webm', captions: string | null = null) => {
    if (!meta) return
    setVideoUrl(url)
    setVideoSize(size)
    setOutputFormat(format)
    setCaptionsUrl(captions)
    setPhase('done')
    setHistory((h) => [
      {
        url: meta.url, title: meta.title, kindLabel: meta.kindLabel,
        template: template.name, aspect, duration, createdAt: Date.now(),
      },
      ...h.filter((x) => x.url !== meta.url),
    ])
  }

  const onGenerate = async () => {
    if (!meta || phase === 'generating') return
    setError('')
    setPhase('generating')
    setProgress(0)
    setStage('queued')
    setVideoUrl(null)
    setCaptionsUrl(null)
    generationController.current?.abort()
    const controller = new AbortController()
    generationController.current = controller
    try {
      if (hybridApiEnabled) {
        const job = await createHybridJob({
          url: meta.url, template: templateId, aspect, durationSec: duration,
          aiClips, narration, music,
        })
        setStage(job.stage)
        const result = await waitForHybridJob(job.id, (update) => {
          setProgress(update.progress)
          setStage(update.stage)
        }, controller.signal)
        const url = hybridDownloadUrl(result)
        if (!url) throw new Error('The render finished without a downloadable artifact')
        completeGeneration(url, result.size || 0, 'mp4', hybridCaptionsUrl(result))
      } else {
        setStage('rendering_browser')
        const blob = await generateVideo({
          meta, template, aspect, durationSec: duration,
          onProgress: setProgress,
        })
        completeGeneration(URL.createObjectURL(blob), blob.size, 'webm')
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setError(error instanceof Error ? error.message : 'Video generation failed. Please try again.')
      setPhase('error')
    }
  }

  const download = () => {
    if (!videoUrl || !meta) return
    const a = document.createElement('a')
    a.href = videoUrl
    const slug = meta.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'url2video'
    a.download = `${slug}-${aspect.replace(':', 'x')}.${outputFormat}`
    a.click()
  }

  const kindIcon = (kind: string) => {
    switch (kind) {
      case 'youtube': return <Youtube size={15} />
      case 'article': return <FileText size={15} />
      case 'video-file': return <Video size={15} />
      default: return <Globe size={15} />
    }
  }

  const embed = meta ? youtubeEmbed(meta.url) : null

  return (
    <div>
      <div className="bg-fx" />
      <div className="wrap">
        <nav>
          <div className="logo">
            <div className="logo-mark"><Clapperboard size={18} /></div>
            <span>URL<em>2</em>VIDEO</span>
          </div>
          <div className="nav-links">
            <a className="nav-pill" href="#studio">Studio</a>
            <a className="nav-pill" href="#how">How it works</a>
            <a className="nav-pill" href="#history">History</a>
          </div>
        </nav>

        <header className="hero">
          <div className="hero-badge"><Sparkles size={13} /> Paste a link. Get a video.</div>
          <h1>Turn <span className="grad">any URL</span> into a<br />watchable video</h1>
          <p>
            {hybridApiEnabled
              ? 'Paste a link and our hybrid pipeline will storyboard it, generate AI clips on a GPU worker, add narration and captions, and encode a polished MP4.'
              : 'Paste a link and explore the browser renderer. Configure VITE_API_URL to enable the hybrid GPU pipeline with AI clips, narration, captions, and MP4 output.'}
          </p>

          <form className="urlbar" onSubmit={onSubmit}>
            <div className="urlbar-inner">
              <Link2 size={20} />
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Paste any URL here — https://…"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
              />
              <button className="btn-primary" type="submit" disabled={busy || !input.trim()}>
                {phase === 'loading-meta'
                  ? <><Loader2 size={17} className="spinner" /> Reading…</>
                  : <><Zap size={17} /> Analyze</>}
              </button>
            </div>
          </form>

          <div className="examples">
            <span>Try one:</span>
            {EXAMPLES.map((ex) => (
              <button
                key={ex.url}
                className="chip"
                onClick={() => { setInput(ex.url); void analyze(ex.url) }}
                disabled={busy}
              >
                {ex.label}
              </button>
            ))}
          </div>

          {error && <div className="error">{error}</div>}
        </header>

        <section className="studio" id="studio">
          {/* LEFT — preview */}
          <div className="panel">
            <h3><MonitorSmartphone size={17} /> Link preview</h3>
            {!meta ? (
              <div className="empty-state">
                <MousePointerClick size={40} />
                <p>Paste a URL above and hit <b>Analyze</b>.<br />We’ll pull its title, description, thumbnail and a live screenshot.</p>
              </div>
            ) : (
              <>
                {embed ? (
                  <iframe className="yt-frame" src={embed} title="YouTube preview" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
                ) : (
                  <div className="preview-thumb">
                    {meta.image ? (
                      <img src={meta.image} alt="" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} />
                    ) : (
                      <div className="ph">No thumbnail available — the video will use a styled title card instead.</div>
                    )}
                    <span className="kind-tag">{meta.kindLabel}</span>
                  </div>
                )}
                <div className="preview-title">{meta.title}</div>
                {meta.description && <div className="preview-desc">{meta.description}</div>}
                <div className="preview-url">{kindIcon(meta.kind)} {meta.url}</div>
                <div className="preview-actions">
                  <a className="btn-ghost" href={meta.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={15} /> Open original
                  </a>
                  {meta.screenshot && (
                    <a className="btn-ghost" href={meta.screenshot} target="_blank" rel="noreferrer">
                      <Film size={15} /> View screenshot
                    </a>
                  )}
                </div>
              </>
            )}
          </div>

          {/* RIGHT — controls + result */}
          <div className="panel">
            <h3><Clapperboard size={17} /> Video studio</h3>
            <div className="mode-badge">{hybridApiEnabled ? 'Hybrid GPU pipeline' : 'Browser fallback'}</div>

            <div className="ctrl-label">Template</div>
            <div className="seg">
              {TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  className={`seg-btn ${templateId === t.id ? 'active' : ''}`}
                  onClick={() => setTemplateId(t.id)}
                  disabled={busy}
                >
                  <span className="swatch" style={{ background: `linear-gradient(135deg, ${t.accent}, ${t.accent2})` }} />
                  {t.name}
                  <small>{t.tagline.split(',')[0]}</small>
                </button>
              ))}
            </div>

            <div className="ctrl-label">Aspect ratio</div>
            <div className="seg cols-3">
              {(Object.keys(ASPECTS) as AspectId[]).map((a) => (
                <button
                  key={a}
                  className={`seg-btn ${aspect === a ? 'active' : ''}`}
                  onClick={() => setAspect(a)}
                  disabled={busy}
                >
                  {a}
                  <small>{ASPECTS[a].hint}</small>
                </button>
              ))}
            </div>

            <div className="ctrl-label">Duration</div>
            <div className="dur-row">
              <Clock size={16} style={{ color: 'var(--muted)' }} />
              <input
                type="range" min={6} max={60} step={1} value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                disabled={busy}
              />
              <output>{duration}s</output>
            </div>

            {hybridApiEnabled && (
              <>
                <div className="ctrl-label">Pipeline options</div>
                <div className="toggle-row">
                  <label><input type="checkbox" checked={aiClips} onChange={(e) => setAiClips(e.target.checked)} disabled={busy} /> AI clips</label>
                  <label><input type="checkbox" checked={narration} onChange={(e) => setNarration(e.target.checked)} disabled={busy} /> Narration</label>
                  <label><input type="checkbox" checked={music} onChange={(e) => setMusic(e.target.checked)} disabled={busy} /> Music</label>
                </div>
              </>
            )}

            <button className="btn-primary generate-btn" onClick={onGenerate} disabled={!meta || busy}>
              {phase === 'generating'
                ? <><Loader2 size={18} className="spinner" /> Rendering video…</>
                : <><Play size={18} /> Generate video</>}
            </button>

            {phase === 'generating' && (
              <div className="progress-wrap">
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progress}%` }} />
                </div>
                <div className="progress-text">
                  {STAGE_LABELS[stage] || stage} · {Math.round(progress)}%
                </div>
              </div>
            )}

            {phase === 'done' && videoUrl && (
              <div style={{ marginTop: 22 }}>
                <video className="result-video" src={videoUrl} controls playsInline loop />
                <div className="result-meta">
                  <button className="btn-primary" onClick={download}>
                    <Download size={17} /> Download .{outputFormat}
                  </button>
                  {captionsUrl && (
                    <a className="btn-ghost" href={captionsUrl} download={`${meta?.title.replace(/[^\w-]+/g, '-') || 'url2video'}.srt`}>
                      <Download size={16} /> SRT
                    </a>
                  )}
                  <button className="btn-ghost" onClick={() => { setVideoUrl(null); setPhase('ready') }}>
                    Make another
                  </button>
                </div>
                <div className="progress-text" style={{ textAlign: 'left', marginTop: 10 }}>
                  {template.name} · {aspect} · {duration}s · {(videoSize / 1024 / 1024).toFixed(2)} MB
                </div>
              </div>
            )}
          </div>
        </section>

        {/* HOW */}
        <section className="how" id="how">
          <div className="how-card">
            <div className="num">1</div>
            <h4>Paste any URL</h4>
            <p>Webpages, articles, YouTube videos, social posts, direct video files — the analyzer detects the type automatically.</p>
          </div>
          <div className="how-card">
            <div className="num">2</div>
            <h4>Pick a style</h4>
            <p>Choose a template, aspect ratio (landscape, vertical, square) and length. The video is storyboarded from the link’s real content.</p>
          </div>
          <div className="how-card">
            <div className="num">3</div>
            <h4>Download the video</h4>
            <p>{hybridApiEnabled
              ? 'The API queues the job, the GPU worker generates visuals and narration, and HyperFrames/FFmpeg assemble the final MP4.'
              : 'The browser fallback uses Canvas + MediaRecorder. Connect the API and GPU worker for the full hybrid pipeline.'}</p>
          </div>
        </section>

        {/* HISTORY */}
        <section className="history" id="history">
          <h2><History size={20} style={{ verticalAlign: -3, marginRight: 8 }} />Recent videos</h2>
          <p className="sub">Your last conversions, saved in this browser.</p>
          {history.length === 0 ? (
            <div className="panel empty-state">
              <p>Nothing here yet — generate your first video above.</p>
            </div>
          ) : (
            <>
              <div className="history-grid">
                {history.map((h) => (
                  <button
                    key={h.url + h.createdAt}
                    className="hist-card"
                    onClick={() => { setInput(h.url); void analyze(h.url); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
                  >
                    <div className="k">{h.kindLabel}</div>
                    <div className="t">{h.title}</div>
                    <div className="m">
                      <span>{h.template} · {h.aspect} · {h.duration}s</span>
                      <span>{new Date(h.createdAt).toLocaleDateString()}</span>
                    </div>
                  </button>
                ))}
              </div>
              <div style={{ marginTop: 16 }}>
                <button className="btn-ghost" onClick={() => setHistory([])}>
                  <Trash2 size={15} /> Clear history
                </button>
              </div>
            </>
          )}
        </section>

        <footer>{hybridApiEnabled
          ? 'URL2VIDEO — hybrid AI + motion-graphics pipeline. GPU rendering runs on your configured worker.'
          : 'URL2VIDEO — browser fallback active. Connect the API for the full hybrid pipeline.'}</footer>
      </div>
    </div>
  )
}
