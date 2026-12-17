import type { Event, TelemetryFrame, WorldSnapshot } from '../types/generated'
import type { DashboardStore } from './dashboardStore'

const NO_EVENTS: readonly Event[] = []
export const NO_FRAMES: readonly TelemetryFrame[] = []

type Snapshot = ReturnType<DashboardStore['getHud']> | ReturnType<DashboardStore['getRaw']>

export function selectDisplaySource(snapshot: Snapshot, baseWorld: WorldSnapshot | null) {
  const { live, archive, viewMode, liveSpeed } = snapshot
  if (viewMode === 'replay') {
    const run = archive?.detail ?? null
    const history = archive?.frames.frames ?? NO_FRAMES
    let index = history.length - 1
    const seek = archive?.previewTimeS
    if (seek !== undefined) {
      while (index >= 0 && history[index].t > seek) index--
    }
    const frame = history[index] ?? null
    return {
      run,
      history,
      frame,
      visibleCount: index + 1,
      playheadS: seek ?? frame?.t ?? undefined,
      events: run?.events ?? NO_EVENTS,
      world: run?.world ?? baseWorld,
      speed: run?.speed ?? null,
      modeLabel: run ? 'Saved view' : 'Replay',
    }
  }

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
    visibleCount: undefined,
    playheadS: undefined,
    modeLabel: live.activeRun ? 'Live run' : run ? 'Finished run' : 'Idle',
  }
}
