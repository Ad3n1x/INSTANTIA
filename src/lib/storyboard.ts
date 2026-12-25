import type { LinkMeta } from './urlTools'
import { buildScenes, type Scene } from './videoEngine'

let customSceneSequence = 0

export interface EditableScene extends Scene {
  id: string
  duration: number
  narration?: string
}

function equalDurations(count: number, total: number): number[] {
  const safeTotal = Math.max(count, Math.round(total))
  const base = Math.floor(safeTotal / count)
  const remainder = safeTotal - base * count
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0))
}

/** Create an editable, exact-duration timeline from the analyzed link. */
export function createStoryboard(meta: LinkMeta, durationSec: number): EditableScene[] {
  const scenes = buildScenes(meta)
  const durations = equalDurations(scenes.length, durationSec)
  return scenes.map((scene, index) => ({
    ...scene,
    id: `scene-${index + 1}`,
    title: scene.title || '',
    body: scene.body || scene.title || '',
    narration: scene.body || scene.title || '',
    duration: durations[index],
  }))
}

/** Change the total duration while retaining every scene and a one-second minimum. */
export function resizeStoryboard(scenes: EditableScene[], durationSec: number): EditableScene[] {
  if (!scenes.length) return scenes
  if (durationSec < scenes.length) return scenes
  const durations = equalDurations(scenes.length, durationSec)
  return scenes.map((scene, index) => ({ ...scene, duration: durations[index] }))
}

/** Remove a scene and redistribute its time without changing the total. */
export function removeScene(scenes: EditableScene[], index: number): EditableScene[] {
  if (scenes.length <= 1) return scenes
  const remaining = scenes.filter((_, sceneIndex) => sceneIndex !== index)
  return resizeStoryboard(remaining, scenes.reduce((sum, scene) => sum + scene.duration, 0))
}

/** Move a scene while keeping its duration attached to the scene. */
export function moveScene(scenes: EditableScene[], index: number, direction: -1 | 1): EditableScene[] {
  const destination = index + direction
  if (destination < 0 || destination >= scenes.length) return scenes
  const next = [...scenes]
  ;[next[index], next[destination]] = [next[destination], next[index]]
  return next
}

/** Add a scene by taking one second from the longest other scene. */
export function addScene(scenes: EditableScene[]): EditableScene[] {
  if (!scenes.length) return scenes
  const total = scenes.reduce((sum, scene) => sum + scene.duration, 0)
  if (scenes.length >= 12 || scenes.length >= total) return scenes
  let donor = 0
  for (let index = 1; index < scenes.length; index += 1) {
    if (scenes[index].duration > scenes[donor].duration) donor = index
  }
  if (scenes[donor].duration <= 1) return scenes
  const next = scenes.map((scene, index) => index === donor
    ? { ...scene, duration: scene.duration - 1 }
    : scene)
  next.splice(Math.min(donor + 1, next.length), 0, {
    id: `scene-custom-${++customSceneSequence}`, type: 'text', title: 'New scene', body: 'Add a concise story beat.',
    narration: 'Add a concise story beat.', duration: 1,
  })
  return next
}

/**
 * Change one scene's duration and balance the difference across other scenes.
 * Every scene remains at least one second and the total never changes.
 */
export function setSceneDuration(
  scenes: EditableScene[], index: number, requested: number,
): EditableScene[] {
  const total = scenes.reduce((sum, scene) => sum + scene.duration, 0)
  const others = scenes.length - 1
  const desired = Math.max(1, Math.min(total - others, Math.round(requested)))
  const delta = desired - scenes[index].duration
  if (!delta) return scenes
  const next = scenes.map((scene) => ({ ...scene }))
  next[index].duration = desired
  const donors = next.map((_, sceneIndex) => sceneIndex).filter((sceneIndex) => sceneIndex !== index)
  if (delta > 0) {
    let remaining = delta
    let cursor = 0
    while (remaining > 0) {
      const donor = donors[cursor % donors.length]
      if (next[donor].duration > 1) {
        next[donor].duration -= 1
        remaining -= 1
      }
      cursor += 1
      if (cursor > donors.length * (total + 1)) break
    }
  } else {
    let remaining = -delta
    let cursor = 0
    while (remaining > 0) {
      next[donors[cursor % donors.length]].duration += 1
      remaining -= 1
      cursor += 1
    }
  }
  return next
}

export function storyboardDuration(scenes: EditableScene[]): number {
  return scenes.reduce((sum, scene) => sum + scene.duration, 0)
}
