import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Clapperboard, Link2, Loader2, Play, Download, ExternalLink,
  Sparkles, Clock, MonitorSmartphone, History, Trash2, Film,
  Youtube, FileText, Globe, Video, Zap, MousePointerClick,
} from 'lucide-react'
import {
  fetchMeta, isProfileUrl, normalizeUrl, youtubeEmbed, type LinkMeta,
} from './lib/urlTools'
import {
  TEMPLATES, ASPECTS, generateVideo, type TemplateId, type AspectId,
} from './lib/videoEngine'
import {
  API_BASE_URL, apiUrl, cancelExplorerJob, cancelHybridJob, createAnalysisJob, createExplorerJob, createHybridJob, createVercelRenderJob, hybridApiEnabled, hybridCaptionsUrl, hybridDownloadUrl, vercelServerlessEnabled, waitForAnalysis, waitForExplorerJob, waitForHybridJob,
} from './lib/api'
import { canResumeExplorerJob, canReuseExplorerJob, explorerLinkMeta, explorerSceneCount, explorerStoryboard, isExplorerTimeout, type ExplorerJob } from './lib/explorer'
import ExplorerPanel from './components/ExplorerPanel'
import QualityPanel from './components/QualityPanel'
import { canUseVercelCpu } from './lib/runtime'
import { createCreativeVariations, inspectStoryboard, type CreativeVariation } from './lib/quality'
import { defaultNarrationScript } from './lib/narration'
import {
  STATIC_VOICE_OPTIONS,
  VOICE_GROUPS,
  type NarrationVoiceId,
  type VoiceOption,
} from './lib/voices'
import { fetchVoiceCatalog } from './lib/voiceApi'
import {
  addScene, createStoryboard, moveScene, removeScene, resizeStoryboard,
  setSceneDuration, storyboardDuration, type EditableScene,
} from './lib/storyboard'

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

function mediaUrl(value: string): string {
  return /^https?:\/\//i.test(value) ? value : apiUrl(value)
}

function loadHistory(): HistoryItem[] {
  try {
    const raw = localStorage.getItem(LS_KEY)
    return raw ? (JSON.parse(raw) as HistoryItem[]) : []
  } catch {
    return []
  }
}

type Phase = 'idle' | 'loading-meta' | 'ready' | 'generating' | 'done' | 'error'

const ANALYSIS_CURSOR_PREFIX = 'url2video-analysis-cursor:'

function savedAnalysisCursor(url: string): string | null {
  try { return sessionStorage.getItem(`${ANALYSIS_CURSOR_PREFIX}${encodeURIComponent(url)}`) } catch { return null }
}

function saveAnalysisCursor(url: string, cursor: string | null) {
  const key = `${ANALYSIS_CURSOR_PREFIX}${encodeURIComponent(url)}`
  try {
    if (cursor) sessionStorage.setItem(key, cursor)
    else sessionStorage.removeItem(key)
  } catch { /* storage is an optional resume aid, not job state */ }
}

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
  loading_voice: 'Loading the narration voice',
  creating_music: 'Creating the music bed',
  reading_page: 'Reading the public page',
  exploring: 'Exploring public website pages',
  report_ready: 'Preparing website analysis',
  analyzing_page: 'Extracting key points and source coverage',
  analysis_complete: 'Analysis ready',
  completed: 'Video ready',
  failed: 'Render failed',
  canceled: 'Render canceled',
}

export default function App() {
  const [input, setInput] = useState('')
  const [meta, setMeta] = useState<LinkMeta | null>(null)
  const [analysisJobId, setAnalysisJobId] = useState<string | null>(null)
  const [analysisReceiptId, setAnalysisReceiptId] = useState<string | null>(null)
  const [explorerAnalysisJobId, setExplorerAnalysisJobId] = useState<string | null>(null)
  const [analysisNotice, setAnalysisNotice] = useState<string | null>(null)
  const [explorerJob, setExplorerJob] = useState<ExplorerJob | null>(null)
  const [explorerError, setExplorerError] = useState('')
  const [explorerBusy, setExplorerBusy] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [templateId, setTemplateId] = useState<TemplateId>('cinematic')
  const [aspect, setAspect] = useState<AspectId>('16:9')
  const [duration, setDuration] = useState(18)
  const [aiClips, setAiClips] = useState(true)
  const [narration, setNarration] = useState(true)
  const [music, setMusic] = useState(true)
  const [voice, setVoice] = useState<NarrationVoiceId>('reuben')
  const [elevenLabsVoices, setElevenLabsVoices] = useState<VoiceOption[]>([])
  const [voiceCatalogNotice, setVoiceCatalogNotice] = useState<string | null>(null)
  const [script, setScript] = useState('')
  const [scriptDirty, setScriptDirty] = useState(false)
  const [storyboard, setStoryboard] = useState<EditableScene[]>([])
  const [browserCapture, setBrowserCapture] = useState(false)
  const [renderMode, setRenderMode] = useState<'hybrid' | 'browser'>(hybridApiEnabled && !vercelServerlessEnabled ? 'hybrid' : 'browser')
  const [cpuDaemonChecked, setCpuDaemonChecked] = useState(!vercelServerlessEnabled)
  const [cpuDaemonAvailable, setCpuDaemonAvailable] = useState(false)
  const [audioWarning, setAudioWarning] = useState<string | null>(null)
  const [compositor, setCompositor] = useState<'webgl' | 'canvas' | null>(null)
  const [progress, setProgress] = useState(0)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [videoSize, setVideoSize] = useState(0)
  const [outputFormat, setOutputFormat] = useState<'mp4' | 'webm'>('webm')
  const [captionsUrl, setCaptionsUrl] = useState<string | null>(null)
  const [stage, setStage] = useState('queued')
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory)
  const inputRef = useRef<HTMLInputElement>(null)
  const generationController = useRef<AbortController | null>(null)
  const analysisController = useRef<AbortController | null>(null)
  const analysisJobRef = useRef<string | null>(null)
  const explorerController = useRef<AbortController | null>(null)
  const explorerJobRef = useRef<string | null>(null)

  const template = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0]
  const selectedVoiceOption = [...STATIC_VOICE_OPTIONS, ...elevenLabsVoices]
    .find((option) => option.id === voice)
  const busy = phase === 'loading-meta' || phase === 'generating' || explorerBusy
  const speechApiAvailable = hybridApiEnabled || vercelServerlessEnabled
  const useHybrid = hybridApiEnabled && !vercelServerlessEnabled && renderMode === 'hybrid'
  const useVercelCpu = vercelServerlessEnabled && cpuDaemonAvailable
  const runtimeChecking = vercelServerlessEnabled && !cpuDaemonChecked
  const visibleScript = meta && !scriptDirty ? defaultNarrationScript(meta, duration) : script
  const previewFallbackImage = meta?.screenshot ? mediaUrl(meta.screenshot) : null
  const previewImage = meta?.image || previewFallbackImage
  const profileIncomplete = Boolean(meta?.analysis?.profile && (
    vercelServerlessEnabled ? meta.analysis.profile.complete !== true : meta.analysis.profile.complete === false
  ))
  const storyboardTotal = storyboardDuration(storyboard)
  const timelineMismatch = storyboard.length > 0 && storyboardTotal !== duration
  const qualityReport = inspectStoryboard(storyboard, { expectedDuration: duration, aspect })
  const creativeVariations = createCreativeVariations(storyboard, templateId)

  const stopExplorer = useCallback((cancel = true) => {
    explorerController.current?.abort()
    explorerController.current = null
    const id = explorerJobRef.current
    explorerJobRef.current = null
    if (id && cancel) void cancelExplorerJob(id).catch(() => {})
    setExplorerBusy(false)
  }, [])

  useEffect(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(history.slice(0, 24))) } catch { /* ignore */ }
  }, [history])

  useEffect(() => () => {
    if (videoUrl?.startsWith('blob:')) URL.revokeObjectURL(videoUrl)
  }, [videoUrl])
  useEffect(() => () => {
    if (captionsUrl?.startsWith('blob:')) URL.revokeObjectURL(captionsUrl)
  }, [captionsUrl])
  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    if (!vercelServerlessEnabled) {
      setCpuDaemonChecked(true)
      return
    }
    let active = true
    const controller = new AbortController()
    setCpuDaemonChecked(false)
    setCpuDaemonAvailable(false)
    const checkRuntime = async () => {
      try {
        const response = await fetch(apiUrl('/api/health'), { signal: controller.signal, cache: 'no-store' })
        const health = await response.json().catch(() => null) as {
          ok?: boolean
          cpuDaemonSupported?: boolean
        } | null
        if (active) setCpuDaemonAvailable(response.ok && canUseVercelCpu(health))
      } catch (error) {
        if (active && (error as Error)?.name !== 'AbortError') setCpuDaemonAvailable(false)
      } finally {
        if (active) setCpuDaemonChecked(true)
      }
    }
    void checkRuntime()
    return () => {
      active = false
      controller.abort()
    }
  }, [])
  useEffect(() => {
    if (!speechApiAvailable) return
    let active = true
    const controller = new AbortController()
    fetchVoiceCatalog(controller.signal).then((catalog) => {
      if (!active) return
      setElevenLabsVoices(catalog.voices.filter((option) => option.provider === 'elevenlabs'))
      setVoiceCatalogNotice(catalog.elevenLabsError
        || (catalog.elevenLabsTruncated ? 'Showing the first 200 ElevenLabs voices.' : null))
    }).catch((error) => {
      // Local voices remain usable when the optional cloud catalog is offline.
      if (active && (error as Error)?.name !== 'AbortError') setVoiceCatalogNotice(null)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [speechApiAvailable])
  useEffect(() => () => {
    generationController.current?.abort()
    analysisController.current?.abort()
    explorerController.current?.abort()
    if (analysisJobRef.current) void cancelHybridJob(analysisJobRef.current).catch(() => {})
    if (explorerJobRef.current) void cancelExplorerJob(explorerJobRef.current).catch(() => {})
  }, [])

  const analyze = useCallback(async (raw: string) => {
    const url = normalizeUrl(raw)
    if (!url) {
      stopExplorer()
      analysisController.current?.abort()
      analysisController.current = null
      setError('That doesn’t look like a valid URL. Try pasting a full link like https://example.com')
      setPhase('error')
      return
    }
    const isVercelAnalysis = vercelServerlessEnabled
    const requiresWebsiteExploration = isVercelAnalysis && !isProfileUrl(url)
    const useWebsiteExplorer = requiresWebsiteExploration && useVercelCpu
    const resumeExplorerJobId = useWebsiteExplorer && explorerJob && canReuseExplorerJob(explorerJob, url)
      ? explorerJob.id : null
    // Retrying Analyze must not cancel a durable job whose polling timed out.
    // A completed report can also be reused; a different URL or an unavailable
    // explorer still supersedes it explicitly.
    stopExplorer(!resumeExplorerJobId)
    if (resumeExplorerJobId) explorerJobRef.current = resumeExplorerJobId
    analysisController.current?.abort()
    const controller = new AbortController()
    analysisController.current = controller
    analysisJobRef.current = null
    let queuedAnalysisId: string | null = null
    let exploredReport: ExplorerJob['report'] = null
    let retainAnalysisJob = false
    setError('')
    setMeta(null)
    setStoryboard([])
    setAnalysisNotice(null)
    setAnalysisJobId(null)
    setAnalysisReceiptId(null)
    setExplorerAnalysisJobId(null)
    setPhase('loading-meta')
    setProgress(0)
    setStage('queued')
    setVideoUrl(null)
    setCaptionsUrl(null)
    setCompositor(null)
    if (useWebsiteExplorer) setExplorerBusy(true)
    try {
      if ((hybridApiEnabled || vercelServerlessEnabled) && !useVercelCpu) {
        const message = !cpuDaemonChecked
          ? 'Website analysis runtime is still being checked. Try Analyze again shortly.'
          : 'Website analysis requires the Vercel CPU Daemon in this environment. No analysis was completed; try again when it is available.'
        setAnalysisNotice(message)
        throw new Error(message)
      }
      let m: LinkMeta
      if (hybridApiEnabled || vercelServerlessEnabled) {
        try {
          const resumeCursor = isVercelAnalysis ? savedAnalysisCursor(url) : null
          const queued = await createAnalysisJob(url, controller.signal, (update) => {
            setStage(update.stage)
            setProgress(update.progress)
            if (update.explorerJob) {
              setExplorerJob(update.explorerJob)
              explorerJobRef.current = update.explorerJob.id
            }
            // Vercel receipt IDs are resume cursors, not legacy jobs to cancel.
            if (!isVercelAnalysis && update.analysisJobId) queuedAnalysisId = update.analysisJobId
            if (update.explorerJobId) setExplorerAnalysisJobId(update.explorerJobId)
            if (update.nextCursor) saveAnalysisCursor(url, update.nextCursor)
          }, resumeCursor, aspect, useWebsiteExplorer, resumeExplorerJobId)
          queuedAnalysisId = isVercelAnalysis ? null : (queued.analysisJobId || queued.id)
          analysisJobRef.current = isVercelAnalysis ? null : queuedAnalysisId
          setStage(queued.stage)
          setProgress(queued.progress)
          if (isVercelAnalysis && queued.status !== 'completed') {
            throw new Error(useWebsiteExplorer
              ? 'Website exploration did not finish; analyze the page again'
              : 'Vercel analysis did not finish; analyze the page again')
          }
          const result = queued.status === 'completed'
            ? queued
            : await waitForAnalysis(queued.id, (update) => {
              setStage(update.stage)
              setProgress(update.progress)
            }, controller.signal)
          if (!result.meta) throw new Error('The analysis did not include link metadata')
          exploredReport = result.explorerJob?.report || null
          m = { ...result.meta, url, analysis: result.analysis }
          if (isVercelAnalysis && result.analysis?.profile && result.analysis.profile.complete !== true) {
            setAnalysisNotice('Public profile coverage is incomplete. Finish pagination before generating a profile video.')
          }
          if (isVercelAnalysis) {
            setAnalysisReceiptId(result.analysisJobId || null)
            setExplorerAnalysisJobId(result.explorerJobId || null)
          } else setAnalysisJobId(queued.id)
          analysisJobRef.current = null
        } catch (error) {
          if (controller.signal.aborted || (error as Error)?.name === 'AbortError') throw error
          if (useWebsiteExplorer) {
            // Keep the server-side explorer job available for a later status check.
            // Never replace a failed exploration with basic metadata as though
            // the requested website analysis had succeeded.
            retainAnalysisJob = true
            const message = error instanceof Error ? error.message : 'Website exploration failed.'
            const resumeHint = isExplorerTimeout(error) ? ' The exploration job can be checked again later.' : ''
            setAnalysisNotice(`${message}${resumeHint}`)
            throw error
          }
          if (queuedAnalysisId) {
            await cancelHybridJob(queuedAnalysisId).catch(() => {})
            queuedAnalysisId = null
            analysisJobRef.current = null
          }
          if (vercelServerlessEnabled && savedAnalysisCursor(url)
            && error instanceof Error && /receipt|cursor/i.test(error.message)) {
            // Cursors issued by older deployments are not valid receipts.
            // Clear only validation failures; transient network errors remain resumable.
            saveAnalysisCursor(url, null)
          }
          setAnalysisNotice(vercelServerlessEnabled
            ? 'Vercel analysis is unavailable. Showing basic link metadata; Analyze again to resume or restart analysis.'
            : 'Worker analysis is unavailable. Showing basic link metadata; you can still render in the browser.')
          m = await fetchMeta(url, vercelServerlessEnabled ? 'same-origin' : API_BASE_URL || (hybridApiEnabled ? 'same-origin' : ''))
        }
      } else {
        m = await fetchMeta(url)
      }
      if (controller.signal.aborted || analysisController.current !== controller) return
      setMeta(m)
      const exploredScenes = exploredReport ? explorerStoryboard(exploredReport, duration) : []
      if (exploredScenes.length) setDuration(storyboardDuration(exploredScenes))
      setStoryboard(exploredScenes.length ? exploredScenes : createStoryboard(m, duration))
      setScript('')
      setScriptDirty(false)
      setAudioWarning(null)
      setPhase('ready')
    } catch (error) {
      if (queuedAnalysisId && !retainAnalysisJob && !useWebsiteExplorer) {
        await cancelHybridJob(queuedAnalysisId).catch(() => {})
      }
      if (controller.signal.aborted || (error as Error)?.name === 'AbortError' || analysisController.current !== controller) return
      setError(error instanceof Error ? error.message : 'Could not read that link. Check the URL and try again.')
      setPhase('error')
    } finally {
      if (analysisController.current === controller) {
        analysisController.current = null
        if (useWebsiteExplorer) setExplorerBusy(false)
      }
      if (!retainAnalysisJob && queuedAnalysisId && analysisJobRef.current === queuedAnalysisId) {
        analysisJobRef.current = null
      }
    }
  }, [aspect, cpuDaemonChecked, duration, explorerJob, stopExplorer, useVercelCpu])

  const startExplorer = useCallback(async (raw: string) => {
    if (!useVercelCpu) {
      setExplorerError('Website exploration requires the Vercel Queue and CPU Daemon. You can still use the browser Studio.')
      return
    }
    const url = normalizeUrl(raw)
    if (!url) {
      setExplorerError('Enter a valid HTTP or HTTPS URL before exploring.')
      return
    }
    const existingId = explorerJobRef.current
    const existingJob = explorerJob
    const canResume = Boolean(existingId && canResumeExplorerJob(existingJob, url))
    if (!canResume) stopExplorer()
    const controller = new AbortController()
    explorerController.current = controller
    setExplorerBusy(true)
    setExplorerError('')
    if (!canResume) setExplorerJob(null)
    let jobId: string | null = canResume ? existingId : null
    let retainExplorerJob = false
    try {
      if (!jobId) {
        const created = await createExplorerJob({
          url, aspect, maxPages: 3, maxDepth: 1, viewport: 'desktop', includeImages: true,
        }, controller.signal)
        jobId = created.id
        explorerJobRef.current = jobId
        setExplorerJob(created)
      }
      const activeJobId = jobId
      if (!activeJobId) throw new Error('Website exploration could not be started')
      const result = await waitForExplorerJob(activeJobId, (update) => {
        if (explorerController.current === controller) setExplorerJob(update)
      }, controller.signal)
      if (explorerController.current === controller) setExplorerJob(result)
    } catch (caught) {
      if (controller.signal.aborted || explorerController.current !== controller || (caught as Error)?.name === 'AbortError') return
      const message = caught instanceof Error ? caught.message : 'Website exploration failed. Please try again.'
      if (isExplorerTimeout(caught)) {
        retainExplorerJob = true
        setExplorerError(`${message} Job ${jobId || ''} can be checked again later.`)
      } else {
        setExplorerError(message)
        if (jobId) await cancelExplorerJob(jobId).catch(() => {})
      }
    } finally {
      if (explorerController.current === controller) {
        explorerController.current = null
        setExplorerBusy(false)
      }
      if (!retainExplorerJob && explorerJobRef.current === jobId) explorerJobRef.current = null
    }
  }, [explorerJob, stopExplorer, aspect, useVercelCpu])

  const applyExplorer = () => {
    if (!explorerJob || explorerJob.status !== 'completed' || !explorerJob.report) return
    const report = explorerJob.report
    if (report.mode !== 'read-only') return
    const reportMeta = explorerLinkMeta(report)
    const sceneCount = explorerSceneCount(report)
    if (!reportMeta || sceneCount === 0) {
      setExplorerError('This exploration did not include a usable storyboard. Try a different public page.')
      return
    }
    // Keep the server-observed job URL for receipt matching. The public report
    // intentionally removes query strings, but the durable job retains them.
    const sourceUrl = explorerJob.url || reportMeta.url
    const nextMeta: LinkMeta = {
      ...reportMeta,
      url: sourceUrl,
      analysis: reportMeta.analysis ? { ...reportMeta.analysis, sourceUrl } : reportMeta.analysis,
    }
    const nextDuration = Math.max(6, sceneCount, Math.min(60, duration))
    const nextStoryboard = explorerStoryboard(report, nextDuration)
    analysisController.current?.abort()
    if (analysisJobRef.current) void cancelHybridJob(analysisJobRef.current).catch(() => {})
    analysisJobRef.current = null
    explorerJobRef.current = vercelServerlessEnabled ? explorerJob.id : null
    setInput(nextMeta.url)
    setMeta(nextMeta)
    setDuration(nextDuration)
    setStoryboard(nextStoryboard)
    setAnalysisJobId(null)
    setAnalysisReceiptId(null)
    setExplorerAnalysisJobId(vercelServerlessEnabled ? explorerJob.id : null)
    setAnalysisNotice(null)
    setScript('')
    setScriptDirty(false)
    setAudioWarning(null)
    setVideoUrl(null)
    setCaptionsUrl(null)
    setCompositor(null)
    setError('')
    setPhase('ready')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!busy) void analyze(input)
  }

  const completeGeneration = (
    url: string,
    size: number,
    format: 'mp4' | 'webm',
    captions: string | null = null,
    warning: string | null = null,
    selectedCompositor: 'webgl' | 'canvas' | null = null,
  ) => {
    if (!meta) return
    setVideoUrl(url)
    setVideoSize(size)
    setOutputFormat(format)
    setCaptionsUrl(captions)
    setAudioWarning(warning)
    setCompositor(selectedCompositor)
    setPhase('done')
    setHistory((h) => [
      {
        url: meta.url, title: meta.title, kindLabel: meta.kindLabel,
        template: template.name, aspect, duration, createdAt: Date.now(),
      },
      ...h.filter((x) => x.url !== meta.url),
    ])
  }

  const updateStoryboardScene = (index: number, patch: Partial<EditableScene>) => {
    setStoryboard((current) => current.map((scene, sceneIndex) => (
      sceneIndex === index ? { ...scene, ...patch } : scene
    )))
  }

  const applyVariation = (variation: CreativeVariation) => {
    setTemplateId(variation.templateId)
    setStoryboard(variation.scenes)
    setError('')
  }

  const onGenerate = async () => {
    if (!meta || phase === 'generating' || profileIncomplete || timelineMismatch || qualityReport.blocking) return
    setError('')
    setPhase('generating')
    setProgress(0)
    setStage('queued')
    setVideoUrl(null)
    setCaptionsUrl(null)
    setAudioWarning(null)
    setCompositor(null)
    generationController.current?.abort()
    const controller = new AbortController()
    generationController.current = controller
    let hybridJobId: string | null = null
    try {
      if (useHybrid || useVercelCpu) {
        const jobInput = {
          url: meta.url, template: templateId, aspect, durationSec: duration,
          aiClips: useVercelCpu ? false : aiClips, narration, music,
          analysisJobId: useVercelCpu ? analysisReceiptId : analysisJobId,
          explorerJobId: useVercelCpu ? explorerAnalysisJobId : null,
          includeProfile: true,
          script: useVercelCpu ? (scriptDirty ? script : visibleScript) : undefined,
          voice,
          scenes: storyboard,
          browserCapture: useVercelCpu ? browserCapture : false,
        }
        const job = useVercelCpu
          ? await createVercelRenderJob(jobInput)
          : await createHybridJob(jobInput)
        hybridJobId = job.id
        setStage(job.stage)
        const result = await waitForHybridJob(job.id, (update) => {
          setProgress(update.progress)
          setStage(update.stage)
        }, controller.signal)
        const url = hybridDownloadUrl(result)
        if (!url) throw new Error('The render finished without a downloadable artifact')
        completeGeneration(url, result.size || 0, 'mp4', hybridCaptionsUrl(result))
      } else {
        setStage(narration ? 'loading_voice' : music ? 'creating_music' : 'rendering_browser')
        const result = await generateVideo({
          meta, template, aspect, durationSec: duration,
          script: scriptDirty ? script : undefined,
          narration,
          music,
          voice,
          scenes: storyboard,
          signal: controller.signal,
          onProgress: setProgress,
          onAudioProgress: (audioStage, audioProgress) => {
            setStage(audioStage)
            if (audioStage === 'loading_voice') setProgress(audioProgress * 0.35)
            else if (audioStage === 'synthesizing_narration') setProgress(35 + audioProgress * 0.25)
            else setProgress(60 + audioProgress * 0.1)
          },
        })
        const captions = result.srt
          ? URL.createObjectURL(new Blob([result.srt], { type: 'text/srt' }))
          : null
        completeGeneration(
          URL.createObjectURL(result.blob),
          result.blob.size,
          result.format,
          captions,
          [result.warning, result.compositor === 'canvas' ? 'WebGL compositing was unavailable; Canvas 2D fallback was used.' : null].filter(Boolean).join(' ') || null,
          result.compositor,
        )
      }
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') {
        if (hybridJobId) await cancelHybridJob(hybridJobId).catch(() => {})
        setPhase('ready')
        return
      }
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
            {useVercelCpu
              ? 'Paste a public link. Vercel analyzes the page and public profile coverage, then a CPU Daemon renders server-side narration, captions, music, and the MP4.'
              : useHybrid
                ? 'Paste a link and our hybrid pipeline will storyboard it, generate AI clips on a GPU worker, add narration and captions, and encode a polished MP4.'
                : hybridApiEnabled && !vercelServerlessEnabled
                  ? 'Paste a link and create a narrated, captioned video in your browser. You can switch to the remote Hybrid GPU pipeline above.'
                  : 'Paste a public link and create a narrated, captioned video in your browser. Server rendering is used when the current environment supports it.'}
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
          {phase === 'loading-meta' && (
            <div className="analysis-status" role="status">
              <Loader2 size={15} className="spinner" />
              {STAGE_LABELS[stage] || stage} · {Math.round(progress)}%
            </div>
          )}
          {analysisNotice && <div className="warning">{analysisNotice}</div>}
        </header>

        <ExplorerPanel
          url={input}
          job={explorerJob}
          busy={busy}
          exploring={explorerBusy}
          error={explorerError}
          apiAvailable={useVercelCpu}
          onExplore={() => { void startExplorer(input) }}
          onApply={applyExplorer}
        />

        <section className="studio" id="studio">
          {/* LEFT — preview */}
          <div className="panel">
            <h3><MonitorSmartphone size={17} /> Link preview</h3>
            {!meta ? (
              <div className="empty-state">
                <MousePointerClick size={40} />
                <p>Paste a public URL above and hit <b>Analyze</b>.<br />{vercelServerlessEnabled
                ? useVercelCpu
                  ? 'The read-only website explorer will capture public pages and extract evidence for the analysis.'
                  : 'Website exploration requires the Vercel CPU Daemon. Browser rendering remains available.'
                : hybridApiEnabled
                  ? 'Remote Analyze requires an available CPU Daemon; the legacy analyzer is not used as a silent fallback.'
                  : 'Connect the API for page analysis; basic link metadata works offline.'}</p>
              </div>
            ) : (
              <>
                {embed ? (
                  <iframe className="yt-frame" src={embed} title="YouTube preview" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
                ) : (
                  <div className="preview-thumb">
                    {previewImage ? (
                      <img
                        key={previewImage}
                        src={previewImage}
                        alt={meta.title ? `Preview of ${meta.title}` : 'Website preview'}
                        onError={(e) => {
                          const image = e.target as HTMLImageElement
                          if (previewFallbackImage && image.getAttribute('src') !== previewFallbackImage) image.src = previewFallbackImage
                          else image.style.display = 'none'
                        }}
                      />
                    ) : (
                      <div className="ph">No thumbnail available — the video will use a styled title card instead.</div>
                    )}
                    <span className="kind-tag">{meta.kindLabel}</span>
                  </div>
                )}
                <div className="preview-title">{meta.title}</div>
                {meta.description && <div className="preview-desc">{meta.description}</div>}
                {meta.analysis && (
                  <div className="analysis-summary">
                    <div className="analysis-summary-head">
                      <strong>Content analysis</strong>
                      <span>{meta.analysis.pagesRead || 1} {(meta.analysis.pagesRead || 1) === 1 ? 'page' : 'pages'} · {(meta.analysis.coverage || 'public-page').replace(/_/g, ' ')}</span>
                    </div>
                    {Array.isArray(meta.analysis.keyPoints) && meta.analysis.keyPoints.length > 0 && (
                      <ul>
                        {meta.analysis.keyPoints.filter((point) => typeof point === 'string').slice(0, 4).map((point) => <li key={point}>{point}</li>)}
                      </ul>
                    )}
                    {meta.analysis.profile && (
                      <div className="field-hint">
                        Public {meta.analysis.profile.platform} profile · {meta.analysis.profile.posts.length} readable
                        {' '}{meta.analysis.profile.posts.length === 1 ? 'post' : 'posts'}
                        {meta.analysis.profile.postLimit === null
                          ? (meta.analysis.profile.complete ? ' · all readable public posts' : ' · coverage incomplete')
                          : meta.analysis.profile.postLimit > 0 ? ` (limit ${meta.analysis.profile.postLimit})` : ' · post reading disabled'}
                      </div>
                    )}
                    {Array.isArray(meta.analysis.warnings) && meta.analysis.warnings.length > 0 && (
                      <div className="field-hint">{meta.analysis.warnings.join(' ')}</div>
                    )}
                  </div>
                )}
                <div className="preview-url">{kindIcon(meta.kind)} {meta.url}</div>
                <div className="preview-actions">
                  <a className="btn-ghost" href={meta.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={15} /> Open original
                  </a>
                  {meta.screenshot && (
                    <a className="btn-ghost" href={mediaUrl(meta.screenshot)} target="_blank" rel="noreferrer">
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
            <div className="mode-badge">{runtimeChecking ? 'Detecting render runtime…' : useVercelCpu ? 'Vercel CPU Daemon + FFmpeg' : useHybrid ? 'Hybrid GPU pipeline' : 'Browser renderer · WebGL / Canvas'}</div>
            {vercelServerlessEnabled && cpuDaemonChecked && !cpuDaemonAvailable && (
              <div className="field-hint">Server rendering is unavailable in this environment; using the browser renderer.</div>
            )}
            {profileIncomplete && <div className="warning">This public profile has incomplete coverage. Resume analysis pagination before generating its video.</div>}
            {hybridApiEnabled && !vercelServerlessEnabled && (
              <>
                <div className="ctrl-label">Render pipeline</div>
                <div className="seg cols-2">
                  <button className={`seg-btn ${useHybrid ? 'active' : ''}`} onClick={() => setRenderMode('hybrid')} disabled={busy}>
                    Hybrid GPU<small>Remote AI + MP4</small>
                  </button>
                  <button className={`seg-btn ${!useHybrid ? 'active' : ''}`} onClick={() => setRenderMode('browser')} disabled={busy}>
                    Browser<small>WebGL / Canvas + narration</small>
                  </button>
                </div>
              </>
            )}
            {useVercelCpu
              ? <div className="field-hint">The Daemon uses source images, optional routed Chromium capture, or designed placeholders, with bounded CPU camera movement, server-side Phonon CPU narration, optional music, burned-in captions, and FFmpeg H.264/AAC encoding. AI clips are not run on CPU.</div>
              : !useHybrid && <div className="field-hint">WebCodecs MP4 with WebGL camera compositing when available and an explicitly labeled Canvas 2D/MediaRecorder fallback. Narration and music are mixed into the audio track.</div>}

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
            <div className="seg cols-4">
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
                type="range" min={Math.max(6, storyboard.length)} max={60} step={1} value={duration}
                onChange={(e) => {
                  const value = Number(e.target.value)
                  setDuration(value)
                  setStoryboard((current) => resizeStoryboard(current, value))
                }}
                disabled={busy}
              />
              <output>{duration}s</output>
            </div>

            <div className="ctrl-label">Audio & visuals</div>
            <div className="toggle-row">
              {useHybrid && (
                <label><input type="checkbox" checked={aiClips} onChange={(e) => setAiClips(e.target.checked)} disabled={busy} /> AI clips</label>
              )}
              <label><input type="checkbox" checked={narration} onChange={(e) => setNarration(e.target.checked)} disabled={busy} /> Narration</label>
              <label><input type="checkbox" checked={music} onChange={(e) => setMusic(e.target.checked)} disabled={busy} /> Music</label>
              {useVercelCpu && (
                <label><input type="checkbox" checked={browserCapture} onChange={(e) => setBrowserCapture(e.target.checked)} disabled={busy} /> Chromium capture</label>
              )}
            </div>

            {narration && !useHybrid && (
              <div className="voice-picker">
                <div className="ctrl-label">Narration voice</div>
                <select
                  value={voice}
                  onChange={(event) => setVoice(event.target.value as NarrationVoiceId)}
                  disabled={busy}
                  aria-label="Narration voice"
                >
                  {VOICE_GROUPS.filter((group) => group.id !== 'kokoro' || speechApiAvailable).map((group) => (
                    <optgroup key={group.id} label={group.label}>
                      {group.voices.map((option) => (
                        <option key={option.id} value={option.id}>{option.name}</option>
                      ))}
                    </optgroup>
                  ))}
                  {elevenLabsVoices.length > 0 && (
                    <optgroup label="ElevenLabs · cloud">
                      {elevenLabsVoices.map((option) => (
                        <option key={option.id} value={option.id}>{option.name}</option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <div className="field-hint">
                  {selectedVoiceOption?.description || 'Choose a narration voice'} · {selectedVoiceOption?.provider === 'phonon'
                    ? (useVercelCpu ? 'server-side Phonon narration' : 'on-device Phonon narration')
                    : 'server-side narration'}
                </div>
                {voiceCatalogNotice && <div className="field-hint">{voiceCatalogNotice}</div>}
                {!speechApiAvailable && <div className="field-hint">Kokoro and ElevenLabs voices require an API configuration.</div>}
              </div>
            )}

            {!useHybrid && meta && (
              <>
                <div className="ctrl-label">Narration script</div>
                <textarea
                  className="script-editor"
                  value={visibleScript}
                  onChange={(event) => { setScript(event.target.value); setScriptDirty(true) }}
                  placeholder={defaultNarrationScript(meta, duration)}
                  rows={4}
                  disabled={busy}
                  aria-label="Narration script"
                />
                <div className="field-hint">{useVercelCpu
                  ? 'Edit the generated script or use the default. The Vercel Daemon synthesizes this script server-side with the selected voice, then adds optional music and burned-in plus SRT captions.'
                  : 'Edit the generated script or use the default. Narration uses the selected voice, with optional music and burned-in plus SRT captions. If the selected voice is unavailable, the built-in compatibility voice is used.'}</div>
              </>
            )}

            {meta && storyboard.length > 0 && (
              <div className="storyboard-editor">
                <div className="ctrl-label storyboard-title">
                  <span>Storyboard & timeline</span>
                  <output>{storyboardTotal}s total</output>
                </div>
                {storyboard.map((scene, index) => (
                  <div className="scene-editor" key={scene.id}>
                    <div className="scene-editor-head">
                      <strong>{index + 1}. {scene.type}</strong>
                      <div className="scene-editor-actions">
                        <button type="button" aria-label={`Move scene ${index + 1} up`} disabled={busy || index === 0} onClick={() => setStoryboard((current) => moveScene(current, index, -1))}>↑</button>
                        <button type="button" aria-label={`Move scene ${index + 1} down`} disabled={busy || index === storyboard.length - 1} onClick={() => setStoryboard((current) => moveScene(current, index, 1))}>↓</button>
                        <button type="button" aria-label={`Remove scene ${index + 1}`} disabled={busy || storyboard.length === 1} onClick={() => setStoryboard((current) => removeScene(current, index))}>Remove</button>
                      </div>
                    </div>
                    <input
                      className="scene-title-input" aria-label={`Scene ${index + 1} title`}
                      value={scene.title || ''} disabled={busy}
                      onChange={(event) => updateStoryboardScene(index, { title: event.target.value })}
                      placeholder="Scene title"
                    />
                    <textarea
                      className="scene-body-input" aria-label={`Scene ${index + 1} body`}
                      value={scene.body || ''} disabled={busy} rows={2}
                      onChange={(event) => updateStoryboardScene(index, { body: event.target.value, narration: event.target.value })}
                      placeholder="Scene description or narration"
                    />
                    <div className="scene-editor-bottom">
                      <label>Seconds
                        <input
                          type="number" min={1} max={duration} step={1} value={scene.duration}
                          disabled={busy} aria-label={`Scene ${index + 1} duration`}
                          onChange={(event) => setStoryboard((current) => setSceneDuration(current, index, Number(event.target.value)))}
                        />
                      </label>
                      <input
                        className="scene-image-input" aria-label={`Scene ${index + 1} image URL`}
                        value={scene.image || ''} disabled={busy} placeholder="Image URL (optional)"
                        onChange={(event) => updateStoryboardScene(index, { image: event.target.value || null })}
                      />
                    </div>
                  </div>
                ))}
                <button
                  type="button" className="btn-ghost add-scene-btn" disabled={busy || storyboard.length >= 12 || storyboardTotal <= storyboard.length}
                  onClick={() => setStoryboard((current) => addScene(current))}
                >+ Add scene</button>
                <div className="field-hint">Edit the story and timing before rendering. Durations are balanced automatically and must total {duration}s.</div>
                {timelineMismatch && <div className="warning">Scene durations total {storyboardTotal}s. Match the duration slider to the timeline or adjust the scene timings before generating.</div>}
              </div>
            )}

            {meta && (
              <QualityPanel
                report={qualityReport}
                variations={creativeVariations}
                busy={busy}
                onApply={applyVariation}
              />
            )}

            <button className="btn-primary generate-btn" onClick={onGenerate} disabled={!meta || busy || profileIncomplete || timelineMismatch || qualityReport.blocking || storyboard.length === 0}>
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
                <video className="result-video" src={videoUrl} controls playsInline loop aria-label="Generated video with audio" />
                {audioWarning && <div className="warning">{audioWarning}</div>}
                <div className="result-meta">
                  <button className="btn-primary" onClick={download}>
                    <Download size={17} /> Download .{outputFormat}
                  </button>
                  {captionsUrl && (
                    <a className="btn-ghost" href={captionsUrl} download={`${meta?.title.replace(/[^\w-]+/g, '-') || 'url2video'}.srt`}>
                      <Download size={16} /> SRT
                    </a>
                  )}
                  <button className="btn-ghost" onClick={() => {
                    setVideoUrl(null)
                    setCaptionsUrl(null)
                    setAudioWarning(null)
                    setCompositor(null)
                    setPhase('ready')
                  }}>
                    Make another
                  </button>
                </div>
                <div className="progress-text" style={{ textAlign: 'left', marginTop: 10 }}>
                  {template.name} · {aspect} · {duration}s · {(videoSize / 1024 / 1024).toFixed(2)} MB
                  <br />{narration ? 'Narration' : 'No narration'} · {music ? 'Music' : 'No music'} · SRT captions
                  {compositor && <><br />{compositor === 'webgl' ? 'WebGL camera compositing' : 'Canvas 2D compositing fallback'}</>}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* HOW */}
        <section className="how" id="how">
          <div className="how-card">
            <div className="num">1</div>
            <h4>Paste a public URL</h4>
            <p>Webpages, articles, videos, and public profile pages are detected automatically. Workers read only publicly accessible content.</p>
          </div>
          <div className="how-card">
            <div className="num">2</div>
            <h4>Review the analysis</h4>
            <p>See extracted key points and source coverage when available, then choose a template, aspect ratio, length, voice, and narration.</p>
          </div>
          <div className="how-card">
            <div className="num">3</div>
            <h4>Render and download</h4>
            <p>{useVercelCpu
              ? 'The Vercel Daemon polls the render queue, synthesizes narration on the CPU, and uses FFmpeg to assemble source imagery or placeholders, music, captions, and the final MP4.'
              : useHybrid
                ? 'The queued worker generates visuals and narration from the reviewed plan, then HyperFrames/FFmpeg assemble the final MP4.'
                : 'The browser renderer uses deterministic WebCodecs MP4 when available, WebGL camera compositing when supported, and an explicitly labeled Canvas 2D/MediaRecorder fallback. Narration, music, editable storyboards, burned-in captions, and SRT downloads stay in the same preview-to-download flow.'}</p>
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

        <footer>{useVercelCpu
          ? 'URL2VIDEO — Vercel CPU Daemon + server-side narration + FFmpeg. Large MP4 and SRT artifacts are stored outside Function responses.'
          : useHybrid
            ? 'URL2VIDEO — hybrid AI + motion-graphics pipeline. GPU rendering runs on your configured worker.'
            : 'URL2VIDEO — narrated browser renderer with captions and downloadable audio-video MP4. Hybrid GPU rendering remains available when configured.'}</footer>
      </div>
    </div>
  )
}
