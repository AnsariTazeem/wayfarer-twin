import type { ConnectionStatus } from '../hooks/useLiveSocket'
import { FrameJournal } from '../lib/frameJournal'
import { initialLiveState, reduceLive, type LiveState } from '../lib/wsReducer'
import type { TelemetryFrame } from '../types/generated'
import type { WsMessage } from '../types/ws'

const HUD_PERIOD_MS = 100
const STALE_AFTER_MS = 1000

export type ViewMode = 'live' | 'replay'

interface RawSnapshot {
  viewMode: ViewMode
  live: LiveState
  history: readonly TelemetryFrame[]
  liveSpeed: number
}

interface HudSnapshot {
  viewMode: ViewMode
  live: LiveState
  // Live plots share the HUD cadence; capture the same bounded journal revision as the frame.
  history: readonly TelemetryFrame[]
  liveSpeed: number
  connection: ConnectionStatus
  hasLiveSnapshot: boolean
  stale: boolean
}

export function createDashboardStore() {
  const journal = new FrameJournal()
  const rawListeners = new Set<() => void>()
  const hudListeners = new Set<() => void>()
  let raw: RawSnapshot = {
    viewMode: 'live',
    live: initialLiveState,
    history: journal.frames,
    liveSpeed: 1,
  }
  let hud: HudSnapshot = {
    viewMode: 'live',
    live: initialLiveState,
    history: [],
    liveSpeed: 1,
    connection: 'connecting',
    hasLiveSnapshot: false,
    stale: false,
  }
  let lastHud = -Infinity
  let hudTimer: ReturnType<typeof setTimeout> | null = null
  let staleTimer: ReturnType<typeof setTimeout> | null = null

  const signalHud = () => hudListeners.forEach((listener) => listener())

  const flushHud = () => {
    if (hudTimer !== null) clearTimeout(hudTimer)
    hudTimer = null
    lastHud = performance.now()
    // The raw journal appends in place. Keep a stable prefix for this publication so plot
    // ranges, labels and pointer inspection cannot see samples ahead of their displayed frame.
    const history =
      raw.history.length === hud.history.length &&
      raw.history[0] === hud.history[0] &&
      raw.history.at(-1) === hud.history.at(-1)
        ? hud.history
        : raw.history.slice()
    hud = {
      ...hud,
      viewMode: raw.viewMode,
      live: raw.live,
      history,
      liveSpeed: raw.liveSpeed,
    }
    signalHud()
  }

  const scheduleHud = () => {
    if (hudTimer !== null) return
    const remaining = HUD_PERIOD_MS - (performance.now() - lastHud)
    if (remaining <= 0) flushHud()
    else hudTimer = setTimeout(flushHud, remaining)
  }

  const setStale = (stale: boolean) => {
    if (stale !== hud.stale) {
      hud = { ...hud, stale }
      signalHud()
    }
  }

  const noteFrame = () => {
    if (staleTimer !== null) clearTimeout(staleTimer)
    staleTimer = null
    setStale(false)
    if (raw.live.activeRun) {
      staleTimer = setTimeout(() => {
        staleTimer = null
        setStale(true)
      }, STALE_AFTER_MS + 1)
    }
  }

  const setConnection = (connection: ConnectionStatus) => {
    if (hud.connection !== connection) {
      hud = { ...hud, connection, hasLiveSnapshot: connection === 'online' && hud.hasLiveSnapshot }
      signalHud()
    }
  }

  const setViewMode = (viewMode: ViewMode) => {
    if (viewMode === raw.viewMode) return
    raw = { ...raw, viewMode }
    rawListeners.forEach((listener) => listener())
    flushHud()
  }

  const confirmLiveSpeed = (runId: string, liveSpeed: number): boolean => {
    if (
      raw.live.activeRun?.id !== runId ||
      !Number.isFinite(liveSpeed) ||
      liveSpeed < 0.5 ||
      liveSpeed > 4
    )
      return false
    if (liveSpeed !== raw.liveSpeed) {
      raw = { ...raw, liveSpeed }
      rawListeners.forEach((listener) => listener())
      flushHud()
    }
    return true
  }

  const receive = (message: WsMessage): boolean => {
    const live = reduceLive(raw.live, message)
    if (live === raw.live) return false
    if (
      !hud.hasLiveSnapshot &&
      (message.type === 'hello' ||
        message.type === 'run_started' ||
        message.type === 'run_finished')
    ) {
      hud = { ...hud, hasLiveSnapshot: true }
    }
    journal.ingest(message)
    const liveSpeed =
      message.type === 'hello' && Number.isFinite(message.simSpeed)
        ? message.simSpeed
        : message.type === 'run_started'
          ? message.run.speed
          : raw.liveSpeed
    raw = {
      ...raw,
      live,
      liveSpeed,
      history: journal.frames,
    }
    rawListeners.forEach((listener) => listener())
    if (message.type !== 'event') noteFrame()
    if (message.type === 'frame' && hud.live.frame !== null) scheduleHud()
    else if (message.type === 'event') scheduleHud()
    else flushHud()
    return true
  }

  const dispose = () => {
    if (hudTimer !== null) clearTimeout(hudTimer)
    if (staleTimer !== null) clearTimeout(staleTimer)
    hudTimer = null
    staleTimer = null
  }

  return {
    receive,
    setConnection,
    setViewMode,
    confirmLiveSpeed,
    dispose,
    getRaw: () => raw,
    getHud: () => hud,
    subscribeRaw: (listener: () => void) => {
      rawListeners.add(listener)
      return () => rawListeners.delete(listener)
    },
    subscribeHud: (listener: () => void) => {
      hudListeners.add(listener)
      return () => hudListeners.delete(listener)
    },
  }
}

export type DashboardStore = ReturnType<typeof createDashboardStore>
