import type { ConnectionStatus } from '../hooks/useLiveSocket'
import { FrameJournal } from '../lib/frameJournal'
import { initialLiveState, reduceLive, type LiveState } from '../lib/wsReducer'
import type { FramesResponse, RunDetail, TelemetryFrame } from '../types/generated'
import type { WsMessage } from '../types/ws'

const HUD_PERIOD_MS = 100
const STALE_AFTER_MS = 1000

export interface ArchiveSelection {
  detail: RunDetail
  frames: FramesResponse
  previewTimeS?: number
}

export type ViewMode = 'live' | 'replay'

interface RawSnapshot {
  viewMode: ViewMode
  live: LiveState
  history: readonly TelemetryFrame[]
  liveSpeed: number
  archive: ArchiveSelection | null
}

interface HudSnapshot {
  viewMode: ViewMode
  live: LiveState
  liveSpeed: number
  archive: ArchiveSelection | null
  connection: ConnectionStatus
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
    archive: null,
  }
  let hud: HudSnapshot = {
    viewMode: 'live',
    live: initialLiveState,
    liveSpeed: 1,
    archive: null,
    connection: 'connecting',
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
    hud = {
      ...hud,
      viewMode: raw.viewMode,
      live: raw.live,
      liveSpeed: raw.liveSpeed,
      archive: raw.archive,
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
      hud = { ...hud, connection }
      signalHud()
    }
  }

  const selectArchive = (archive: ArchiveSelection | null) => {
    raw = { ...raw, archive, viewMode: archive ? 'replay' : raw.viewMode }
    rawListeners.forEach((listener) => listener())
    flushHud()
  }

  const setViewMode = (viewMode: ViewMode) => {
    if (viewMode === raw.viewMode) return
    raw = { ...raw, viewMode }
    rawListeners.forEach((listener) => listener())
    flushHud()
  }

  const seekArchive = (runId: string, seconds: number) => {
    const archive = raw.archive
    if (
      raw.viewMode !== 'replay' ||
      !archive ||
      archive.detail.id !== runId ||
      !Number.isFinite(seconds)
    )
      return
    const previewTimeS = Math.max(0, seconds)
    if (archive.previewTimeS === previewTimeS) return
    selectArchive({ ...archive, previewTimeS })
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
    selectArchive,
    setViewMode,
    seekArchive,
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
