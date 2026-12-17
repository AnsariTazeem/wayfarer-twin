import { resolveReplayCursor, type ReplayPoses } from '../replay/replaySource'
import type { ReplayState } from '../replay/replayStore'
import type { Event, RunDetail, RunMeta, TelemetryFrame, WorldSnapshot } from '../types/generated'
import type { DashboardStore } from './dashboardStore'

const NO_EVENTS: readonly Event[] = []
const NO_FRAMES: readonly TelemetryFrame[] = []

type Snapshot = ReturnType<DashboardStore['getHud']> | ReturnType<DashboardStore['getRaw']>

export interface DisplaySource {
  run: RunMeta | RunDetail | null
  history: readonly TelemetryFrame[]
  frame: TelemetryFrame | null
  events: readonly Event[]
  world: WorldSnapshot | null
  speed: number | null
  modeLabel: string
  playheadS?: number
  visibleCount?: number
  replay?: { poses: ReplayPoses | null; seekVersion: number }
}

export function selectLiveDisplay(
  snapshot: Snapshot,
  baseWorld: WorldSnapshot | null,
): DisplaySource {
  const { live, liveSpeed } = snapshot
  const run = live.activeRun ?? live.finished?.run ?? null
  const history =
    'history' in snapshot && snapshot.history[0]?.runId === run?.id ? snapshot.history : NO_FRAMES
  return {
    run,
    history,
    frame: live.frame?.runId === run?.id ? live.frame : null,
    events: run ? live.events : NO_EVENTS,
    world: run?.world ?? baseWorld,
    speed: liveSpeed,
    modeLabel: live.activeRun ? 'Live run' : run ? 'Finished run' : 'Idle',
  }
}

export function selectReplayDisplay(
  state: ReplayState,
  baseWorld: WorldSnapshot | null,
): DisplaySource {
  const source = state.source
  const cursor = source ? resolveReplayCursor(source, state.playheadS) : null
  const run = source?.detail ?? null
  return {
    run,
    history: source?.frames ?? NO_FRAMES,
    frame: cursor?.frame ?? null,
    visibleCount: cursor?.trailCount ?? 0,
    playheadS: cursor?.playheadS,
    events: run?.events ?? NO_EVENTS,
    world: run?.world ?? baseWorld,
    speed: source ? state.speed : null,
    modeLabel: 'Replay',
    replay: { poses: cursor?.poses ?? null, seekVersion: state.seekVersion },
  }
}
