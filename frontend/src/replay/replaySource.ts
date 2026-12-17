import { lerpPose } from '../lib/pose'
import type { FramesResponse, RunDetail, TelemetryFrame } from '../types/generated'

export interface ReplaySource {
  readonly kind: 'archive'
  readonly runId: string
  readonly detail: RunDetail
  readonly durationS: number
  readonly frames: readonly TelemetryFrame[]
}

export type ReplayPoses = Pick<TelemetryFrame, 'pose' | 'expectedPose' | 'odomPose'>

export interface ReplayCursor {
  readonly runId: string
  readonly playheadS: number
  readonly index: number
  /** Floor sample for sensors, obstacles, HUD, and targets. Never borrows the next sample. */
  readonly frame: TelemetryFrame | null
  readonly trailCount: number
  /** Only the three poses are interpolated between the neighboring samples. */
  readonly poses: ReplayPoses | null
}

export function makeReplaySource(detail: RunDetail, response: FramesResponse): ReplaySource {
  if (
    detail.id !== response.runId ||
    detail.status === 'running' ||
    detail.schemaVersion !== '1.0'
  ) {
    throw new Error('The saved run does not match the requested replay.')
  }
  if (detail.events.some((event) => event.runId !== detail.id)) {
    throw new Error('The saved events belong to a different run.')
  }
  if (detail.durationS !== null && (!Number.isFinite(detail.durationS) || detail.durationS < 0)) {
    throw new Error('The saved run has an invalid duration.')
  }
  const frames = [...response.frames]
  let t = -1
  let seq = -1
  for (const frame of frames) {
    if (frame.runId !== detail.id || frame.schemaVersion !== '1.0') {
      throw new Error('The saved telemetry belongs to a different or unsupported run.')
    }
    if (
      !Number.isFinite(frame.t) ||
      frame.t < 0 ||
      frame.t <= t ||
      !Number.isInteger(frame.seq) ||
      frame.seq <= seq
    ) {
      throw new Error('The saved telemetry is out of order.')
    }
    t = frame.t
    seq = frame.seq
  }
  return {
    kind: 'archive',
    runId: detail.id,
    detail,
    frames,
    durationS: Math.max(0, detail.durationS ?? 0, t),
  }
}

export function indexAtOrBefore(
  frames: readonly Pick<TelemetryFrame, 't'>[],
  seconds: number,
): number {
  let lo = 0
  let hi = frames.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (frames[mid].t <= seconds) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

export function resolveReplayCursor(source: ReplaySource, seconds: number): ReplayCursor {
  const playheadS = Math.min(source.durationS, Math.max(0, Number.isNaN(seconds) ? 0 : seconds))
  const index = indexAtOrBefore(source.frames, playheadS)
  const frame = source.frames[index] ?? null
  const next = source.frames[index + 1]
  let poses: ReplayPoses | null = null
  if (frame) {
    if (next && playheadS > frame.t) {
      const alpha = (playheadS - frame.t) / (next.t - frame.t)
      poses = {
        pose: lerpPose(frame.pose, next.pose, alpha),
        expectedPose: lerpPose(frame.expectedPose, next.expectedPose, alpha),
        odomPose: lerpPose(frame.odomPose, next.odomPose, alpha),
      }
    } else {
      poses = { pose: frame.pose, expectedPose: frame.expectedPose, odomPose: frame.odomPose }
    }
  }
  return { runId: source.runId, playheadS, index, frame, trailCount: index + 1, poses }
}
