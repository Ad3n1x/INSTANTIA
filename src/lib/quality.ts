import type { AspectId, TemplateId } from './videoEngine'
import type { EditableScene } from './storyboard'

export type QaSeverity = 'critical' | 'warning' | 'info'

export interface QaIssue {
  code: string
  severity: QaSeverity
  title: string
  evidence: string
  recommendation: string
  sceneId?: string
  sceneIndex?: number
}

export interface QualityReport {
  issues: QaIssue[]
  blocking: boolean
  criticalCount: number
  warningCount: number
  reviewRequired: true
  scope: string
}

export interface CreativeVariation {
  id: string
  name: string
  description: string
  kind: 'pacing' | 'style'
  templateId: TemplateId
  scenes: EditableScene[]
}

const DIMENSIONS: Record<AspectId, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '1:1': { width: 960, height: 960 },
  '4:5': { width: 1080, height: 1350 },
}

const TEMPLATE_IDS: TemplateId[] = ['cinematic', 'minimal', 'bold', 'news']
const clean = (value: unknown): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const finiteDuration = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

/**
 * Deterministic pre-render checks, deliberately not represented as visual or
 * audio/video inspection. Warnings require human review; critical issues block
 * only malformed storyboards/timelines.
 */
export function inspectStoryboard(
  scenes: EditableScene[] = [],
  options: { expectedDuration?: number; aspect?: AspectId } = {},
): QualityReport {
  const safeScenes = Array.isArray(scenes) ? scenes : []
  const issues: QaIssue[] = []
  const add = (issue: QaIssue) => issues.push(issue)
  const total = safeScenes.reduce((sum, scene) => {
    const value = finiteDuration(scene?.duration)
    return sum + (Number.isFinite(value) ? value : 0)
  }, 0)

  if (!safeScenes.length) {
    add({
      code: 'empty-storyboard', severity: 'critical', title: 'No scenes to review',
      evidence: 'The storyboard contains zero scenes.',
      recommendation: 'Analyze a link or add a scene before rendering.',
    })
  }
  if (safeScenes.length > 12) {
    add({
      code: 'too-many-scenes', severity: 'critical', title: 'Storyboard exceeds the render limit',
      evidence: `${safeScenes.length} scenes; the supported maximum is 12.`,
      recommendation: 'Remove or combine scenes before rendering.',
    })
  }
  if (Number.isFinite(options.expectedDuration) && total !== options.expectedDuration) {
    add({
      code: 'timeline-mismatch', severity: 'critical', title: 'Timeline duration does not match the export',
      evidence: `Scenes total ${total}s; the selected export duration is ${options.expectedDuration}s.`,
      recommendation: 'Balance scene durations or change the selected duration.',
    })
  }

  const seenContent = new Map<string, number>()
  safeScenes.forEach((scene, index) => {
    const sceneId = clean(scene?.id) || `scene-${index + 1}`
    const label = `Scene ${index + 1} (${sceneId})`
    const duration = finiteDuration(scene?.duration)
    if (!Number.isInteger(duration) || duration < 1) {
      add({
        code: 'invalid-scene-duration', severity: 'critical', sceneId, sceneIndex: index,
        title: `${label} has an invalid duration`,
        evidence: `Duration must be a positive whole second; received ${String(scene?.duration)}.`,
        recommendation: 'Set a whole-second duration of at least 1 second.',
      })
    } else if (duration < 2) {
      add({
        code: 'short-scene', severity: 'warning', sceneId, sceneIndex: index,
        title: `${label} is very short`,
        evidence: `Only ${duration}s is assigned to this scene.`,
        recommendation: 'Check that its visual and narration can be understood.',
      })
    }

    const title = clean(scene?.title)
    const body = clean(scene?.body)
    const narration = clean(scene?.narration) || body || title
    if (!title && !body) {
      add({
        code: 'empty-scene-content', severity: 'warning', sceneId, sceneIndex: index,
        title: `${label} has no readable content`,
        evidence: 'Both title and body are empty.',
        recommendation: 'Add editable text or confirm that this is an intentional visual-only scene.',
      })
    }
    if (['image', 'screenshot'].includes(scene?.type) && !clean(scene?.image)) {
      add({
        code: 'missing-visual', severity: 'warning', sceneId, sceneIndex: index,
        title: `${label} has no source image`,
        evidence: `Scene type is ${scene?.type}, but its image URL is empty.`,
        recommendation: 'Add an authorized image or use a text scene/placeholder.',
      })
    }

    const words = narration ? narration.split(/\s+/).filter(Boolean).length : 0
    if (Number.isFinite(duration) && duration > 0 && words > duration * 3.5) {
      add({
        code: 'narration-pacing', severity: 'warning', sceneId, sceneIndex: index,
        title: `${label} may be narrated too quickly`,
        evidence: `${words} words in ${duration}s exceeds the heuristic threshold of 3.5 words per second.`,
        recommendation: 'Review narration and caption timing; this is not an audio synchronization measurement.',
      })
    }

    const contentKey = (narration || body).toLowerCase()
    if (contentKey) {
      const previous = seenContent.get(contentKey)
      if (previous !== undefined) {
        add({
          code: 'duplicate-scene-content', severity: 'warning', sceneId, sceneIndex: index,
          title: `${label} repeats earlier narration`,
          evidence: `The same narration appears in scenes ${previous + 1} and ${index + 1}.`,
          recommendation: 'Remove duplication or confirm that repetition is intentional.',
        })
      } else {
        seenContent.set(contentKey, index)
      }
    }

    if (options.aspect) {
      const dimensions = scene as EditableScene & { width?: number; height?: number }
      const expected = DIMENSIONS[options.aspect]
      if ((Number.isFinite(dimensions.width) && dimensions.width !== expected.width)
        || (Number.isFinite(dimensions.height) && dimensions.height !== expected.height)) {
        add({
          code: 'aspect-mismatch', severity: 'warning', sceneId, sceneIndex: index,
          title: `${label} has different dimensions`,
          evidence: `Scene is ${dimensions.width || 'unknown'}×${dimensions.height || 'unknown'}; ${options.aspect} expects ${expected.width}×${expected.height}.`,
          recommendation: 'Confirm the aspect setting; server renderers assign dimensions from the selected ratio.',
        })
      }
    }
  })

  const criticalCount = issues.filter((issue) => issue.severity === 'critical').length
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length
  return {
    issues,
    blocking: criticalCount > 0,
    criticalCount,
    warningCount,
    reviewRequired: true,
    scope: 'Deterministic storyboard heuristics only; not visual or audio/video inspection.',
  }
}

function distributeWithMinimum(total: number, weights: number[]): number[] | null {
  const count = weights.length
  if (!count || total < count) return null
  const extraTotal = total - count
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0)
  if (weightTotal <= 0) return null
  const exact = weights.map((weight) => extraTotal * weight / weightTotal)
  const extra = exact.map((value) => Math.floor(value))
  let remaining = extraTotal - extra.reduce((sum, value) => sum + value, 0)
  const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)
  let cursor = 0
  while (remaining > 0) {
    extra[order[cursor % order.length].index] += 1
    remaining -= 1
    cursor += 1
  }
  return extra.map((value) => value + 1)
}

function sameDurations(left: EditableScene[], right: EditableScene[]): boolean {
  return left.every((scene, index) => scene.duration === right[index]?.duration)
}

/** Safe variations change only timing or template, never factual narration. */
export function createCreativeVariations(
  scenes: EditableScene[],
  currentTemplate: TemplateId = 'cinematic',
): CreativeVariation[] {
  const safeScenes = Array.isArray(scenes) ? scenes : []
  if (!safeScenes.length || safeScenes.length > 12) return []
  const total = safeScenes.reduce((sum, scene) => sum + finiteDuration(scene?.duration), 0)
  if (!Number.isFinite(total) || total < safeScenes.length
    || safeScenes.some((scene) => !Number.isInteger(finiteDuration(scene?.duration)) || finiteDuration(scene?.duration) < 1)) return []

  const variations: CreativeVariation[] = []
  const weights = safeScenes.map((_, index) => index === 0 ? 2.2 : index === safeScenes.length - 1 ? 1.2 : 1)
  const pacingDurations = distributeWithMinimum(Math.round(total), weights)
  if (pacingDurations) {
    const pacingScenes = safeScenes.map((scene, index) => ({ ...scene, duration: pacingDurations[index] }))
    if (!sameDurations(safeScenes, pacingScenes)) {
      variations.push({
        id: 'hook-focused-pacing', name: 'Hook-focused pacing', kind: 'pacing', templateId: currentTemplate,
        description: 'Give the opening more time while preserving total duration, narration, and evidence.',
        scenes: pacingScenes,
      })
    }
  }

  TEMPLATE_IDS.filter((templateId) => templateId !== currentTemplate).slice(0, 2).forEach((templateId) => {
    variations.push({
      id: `style-${templateId}`, name: `${templateId[0].toUpperCase()}${templateId.slice(1)} visual style`,
      kind: 'style', templateId, description: 'Keep every scene, narration line, and timing; change only the visual template.',
      scenes: safeScenes.map((scene) => ({ ...scene })),
    })
  })
  return variations
}
