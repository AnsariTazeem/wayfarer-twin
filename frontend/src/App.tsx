import { Activity, Archive, Radio, Waypoints } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { HintTooltip, MetricValue } from './components/ShellPrimitives'
import { PlaybackBar } from './components/PlaybackBar'
import { RunArchive, useRunArchive, type ArchiveReplayRequest } from './components/archive'
import { MissionCharts } from './components/charts/MissionCharts'
import { MissionActions, MissionControls } from './components/mission/MissionControls'
import { TelemetryHud } from './components/mission/TelemetryHud'
import { EventFeed } from './components/mission/EventFeed'
import { useMissionControls } from './components/mission/useMissionControls'
import { TwinViewport } from './components/TwinViewport'
import { useLiveSocket } from './hooks/useLiveSocket'
import { api, ApiError } from './lib/api'
import { createDashboardStore, type DashboardStore, type ViewMode } from './state/dashboardStore'
import { selectLiveDisplay, selectReplayDisplay, type DisplaySource } from './state/displaySource'
import { makeReplaySource } from './replay/replaySource'
import { createReplayStore } from './replay/replayStore'
import { useReplayTransport } from './replay/useReplayTransport'
import type { RunDetail, ScenarioInfo, StartRunRequest, WorldSnapshot } from './types/generated'
import type { WsMessage } from './types/ws'

const CONNECTION_LABELS = {
  connecting: 'Connecting',
  online: 'Online',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
}

type LoadState = 'loading' | 'ready' | 'error'

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error) return error.message
  return 'Unexpected error'
}

interface PaneProps {
  store: DashboardStore
  world: WorldSnapshot | null
  replayView: DisplaySource | null
}
function Viewport({ store, world, replayView }: PaneProps) {
  const raw = useSyncExternalStore(store.subscribeRaw, store.getRaw)
  const source = replayView ?? selectLiveDisplay(raw, world)
  return (
    <TwinViewport
      frame={source.frame}
      world={source.world}
      speed={source.speed ?? 1}
      history={source.history}
      revealCount={source.visibleCount}
      replay={source.replay}
    />
  )
}

function ChartPane({
  store,
  world,
  replayView,
  onSeek,
}: PaneProps & { onSeek?: (seconds: number) => void }) {
  const raw = useSyncExternalStore(store.subscribeRaw, store.getRaw)
  const source = replayView ?? selectLiveDisplay(raw, world)
  return (
    <MissionCharts
      key={(replayView ? 'replay' : 'live') + ':' + (source.run?.id ?? 'no-run')}
      frames={source.history}
      frameVersion={source.history.at(-1)?.seq ?? -1}
      events={source.events}
      timeS={source.playheadS ?? source.frame?.t ?? null}
      displayFrame={source.frame}
      onSeek={onSeek}
    />
  )
}

export default function App() {
  const [store] = useState(createDashboardStore)
  const snapshot = useSyncExternalStore(store.subscribeHud, store.getHud)
  const { live, liveSpeed, connection, stale, viewMode } = snapshot
  const [replay] = useState(createReplayStore)
  const replayState = useSyncExternalStore(replay.subscribe, replay.getSnapshot)
  const savedReplay = replayState.source
  useReplayTransport(replay, viewMode === 'replay', replayState.playing)
  const [scenarios, setScenarios] = useState<ScenarioInfo[]>([])
  const [world, setWorld] = useState<WorldSnapshot | null>(null)
  const [catalogState, setCatalogState] = useState<LoadState>('loading')
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const archive = useRunArchive()
  const refreshArchive = archive.refresh
  const [replayRequest, setReplayRequest] = useState<ArchiveReplayRequest | null>(null)
  const replayLoad = useRef<{ version: number; runId: string | null }>({ version: 0, runId: null })
  const archiveRegion = useRef<HTMLDivElement>(null)
  const arenaRegion = useRef<HTMLElement>(null)
  const seenHello = useRef(false)

  const onLiveMessage = useCallback(
    (message: WsMessage) => {
      if (!store.receive(message)) return
      if (message.type === 'run_finished' || (message.type === 'hello' && seenHello.current)) {
        void refreshArchive()
      }
      if (message.type === 'hello') seenHello.current = true
    },
    [refreshArchive, store],
  )
  useLiveSocket(onLiveMessage, store.setConnection)
  useEffect(() => () => store.dispose(), [store])

  const loadCatalog = useCallback(async (active: () => boolean = () => true) => {
    try {
      const [scenarioList, worldSnapshot] = await Promise.all([api.scenarios(), api.world()])
      if (!active()) return
      setScenarios(scenarioList)
      setWorld(worldSnapshot)
      setCatalogError(null)
      setCatalogState('ready')
    } catch (error) {
      if (!active()) return
      setCatalogError(describeError(error))
      setCatalogState('error')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const active = () => !cancelled
    // Defer the requests so an immediately discarded mount doesn't start extra I/O.
    queueMicrotask(() => {
      if (!active()) return
      void loadCatalog(active)
    })
    return () => {
      cancelled = true
      replayLoad.current.version += 1
    }
  }, [loadCatalog])

  const handleStart = async (input: StartRunRequest) => {
    await api.startRun(input)
  }
  const handleStop = async () => {
    await api.stopRun()
  }
  const handleSpeed = async (speed: number) => {
    const id = store.getRaw().live.activeRun?.id
    if (!id) return
    const result = await api.setSpeed(speed)
    store.confirmLiveSpeed(id, result.speed)
  }
  const cancelReplayLoad = () => {
    replayLoad.current = { version: replayLoad.current.version + 1, runId: null }
    setReplayRequest(null)
  }
  const handleMode = (mode: ViewMode) => {
    if (mode === 'live') {
      cancelReplayLoad()
      replay.pause()
      store.setViewMode('live')
      return
    }
    if (store.getRaw().viewMode === 'replay') return
    if (replay.getSnapshot().source) {
      store.setViewMode('replay')
      arenaRegion.current?.focus()
    } else {
      archiveRegion.current?.focus()
    }
  }
  const retryCatalog = () => {
    setCatalogState('loading')
    setCatalogError(null)
    void loadCatalog()
  }
  const control = useMissionControls({
    scenarios,
    catalogState,
    activeRun: live.activeRun,
    runStatus: live.finished?.run.status ?? null,
    frame: live.frame,
    speed: liveSpeed,
    connection,
    stale,
    pending: false,
    error: catalogError ? 'Scenarios unavailable: ' + catalogError : null,
    mode: viewMode,
    hasSavedRun: Boolean(savedReplay || archive.list.runs?.length),
    onModeChange: handleMode,
    onLaunch: handleStart,
    onStop: handleStop,
    onSpeed: handleSpeed,
    onRetryCatalog: retryCatalog,
  })

  const selectArchiveRun = (runId: string) => {
    cancelReplayLoad()
    void archive.select(runId)
  }

  const openArchiveReplay = async (detail: RunDetail) => {
    if (!archive.isSelected(detail.id)) return
    const version = replayLoad.current.version + 1
    replayLoad.current = { version, runId: detail.id }
    setReplayRequest({ status: 'loading', runId: detail.id })
    const current = () => replayLoad.current.version === version && archive.isSelected(detail.id)
    try {
      const frames = await api.getFrames(detail.id)
      if (!current()) return
      const saved = makeReplaySource(detail, frames)
      replay.load(saved)
      store.setViewMode('replay')
      setReplayRequest(null)
      arenaRegion.current?.focus()
    } catch (error) {
      if (current()) {
        setReplayRequest({
          status: 'error',
          runId: detail.id,
          message: 'Replay unavailable: ' + describeError(error),
        })
      }
    } finally {
      if (replayLoad.current.version === version) replayLoad.current.runId = null
    }
  }

  const deleteArchiveRun = async (runId: string) => {
    if (replayLoad.current.runId === runId) cancelReplayLoad()
    try {
      await archive.remove(runId)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'run_not_found') {
        if (replay.getSnapshot().source?.runId === runId) {
          replay.clear()
          store.setViewMode('live')
        }
      }
      throw error
    }
    if (replay.getSnapshot().source?.runId === runId) {
      replay.clear()
      store.setViewMode('live')
    }
  }

  const replayView = useMemo(
    () => (viewMode === 'replay' ? selectReplayDisplay(replayState, world) : null),
    [replayState, viewMode, world],
  )
  const source = replayView ?? selectLiveDisplay(snapshot, world)
  const { run: displayRun, frame: displayFrame, speed, modeLabel: mode } = source
  const shownTime = source.playheadS ?? displayFrame?.t
  const time = shownTime === undefined ? null : shownTime.toFixed(2) + ' s'
  const connectionLabel =
    stale && connection === 'online' ? 'Telemetry stale' : CONNECTION_LABELS[connection]
  const finished = viewMode === 'live' ? live.finished : null
  const finishedEvents = finished
    ? finished.summary.eventCounts.info +
      finished.summary.eventCounts.warning +
      finished.summary.eventCounts.critical
    : 0

  return (
    <div className="app-shell">
      <a className="skip-link" href="#mission-control">
        Skip to mission control
      </a>
      <header className="top-bar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Waypoints size={17} />
          </span>
          <div>
            <h1>Wayfarer Twin</h1>
            <p className="brand-subtitle">Digital twin dashboard</p>
          </div>
        </div>
        <nav className="navigation" aria-label="Workspace">
          <a href="#mission-control">
            <Activity aria-hidden="true" size={14} /> Mission Control
          </a>
          <a href="#saved-runs">
            <Archive aria-hidden="true" size={14} /> Run Archive
          </a>
        </nav>
        <dl className="header-context" aria-label="Displayed run">
          <div className="header-data">
            <dt className="eyebrow">Mode</dt>
            <dd className="data-value">{mode}</dd>
          </div>
          <div className="header-data">
            <dt className="eyebrow">Scenario</dt>
            <dd className="data-value" title={displayRun?.scenarioName}>
              {displayRun?.scenarioName ?? '—'}
            </dd>
          </div>
          <div className="header-data">
            <dt className="eyebrow">Run ID</dt>
            <dd className="data-value" title={displayRun?.id}>
              {displayRun?.id ?? '—'}
            </dd>
          </div>
          <div className="header-data">
            <dt className="eyebrow">Speed</dt>
            <dd className="data-value">{speed}×</dd>
          </div>
        </dl>
        <div className="top-status">
          <div className="header-data">
            <span className="eyebrow">Sim time</span>
            <MetricValue>{time ?? '—'}</MetricValue>
          </div>
          <HintTooltip text="Connection to the live simulation stream.">
            <span
              className={
                'connection-pill connection-' +
                (stale && connection === 'online' ? 'stale' : connection)
              }
              role="status"
            >
              <Radio aria-hidden="true" size={14} />
              {connectionLabel}
            </span>
          </HintTooltip>
        </div>
        <div className="actions top-actions">
          <MissionActions control={control} />
        </div>
      </header>

      <main
        id="mission-control"
        className="layout"
        tabIndex={-1}
        aria-label="Mission Control workspace"
      >
        <div className="workspace">
          <section
            ref={arenaRegion}
            tabIndex={-1}
            className="panel stage-panel"
            aria-labelledby="arena-title"
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Twin viewport</p>
                <h2 id="arena-title">Rover arena</h2>
              </div>
            </div>
            <Viewport store={store} world={world} replayView={replayView} />
            {viewMode === 'replay' ? <PlaybackBar replay={replay} state={replayState} /> : null}
            <div className="stage-caption">
              <span>{displayRun?.scenarioName ?? 'Arena overview'}</span>
              <span className="data-value">
                {time ? 't = ' + time : viewMode === 'replay' ? 'No saved frame selected' : 'Idle'}
              </span>
            </div>
            <dl className="stage-meta">
              <div>
                <dt>Scenario</dt>
                <dd>{displayRun?.scenarioName ?? 'Not selected'}</dd>
              </div>
              <div>
                <dt>Run ID</dt>
                <dd className="data-value">{displayRun?.id ?? '—'}</dd>
              </div>
              <div>
                <dt>Speed</dt>
                <dd className="data-value">{speed}×</dd>
              </div>
            </dl>
          </section>
          <section
            className="panel chart-slot"
            data-testid="mission-charts"
            aria-labelledby="chart-title"
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Mission stream</p>
                <h2 id="chart-title">Telemetry timeline</h2>
              </div>
            </div>
            <ChartPane
              store={store}
              world={world}
              replayView={replayView}
              onSeek={replayView?.run ? replay.seek : undefined}
            />
          </section>
        </div>

        <aside className="sidebar" aria-label="Run inspector">
          <section
            className="panel inspector"
            data-testid="mission-controls"
            aria-labelledby="inspector-title"
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Run controls</p>
                <h2 id="inspector-title">Mission Control</h2>
              </div>
            </div>
            <div className="panel-body">
              <MissionControls control={control} />
              {catalogError ? (
                <button className="button button-secondary" type="button" onClick={retryCatalog}>
                  Try again
                </button>
              ) : null}
              {viewMode === 'live' && stale ? (
                <p className="warning">Live data is delayed. Showing the last received frame.</p>
              ) : null}
            </div>
          </section>

          <section
            className="panel inspector"
            data-testid="sidebar-sensors"
            aria-labelledby="telemetry-title"
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Health inspector</p>
                <h2 id="telemetry-title">Telemetry</h2>
              </div>
            </div>
            <div className="panel-body">
              <ul className="track-legend" aria-label="Path legend">
                <li>Observed</li>
                <li className="ideal">Ideal reference</li>
                <li className="odometry">Wheel odometry</li>
              </ul>
              {viewMode === 'live' && live.activeRun && !displayFrame ? (
                <p className="hint" role="status">
                  Waiting for the first telemetry frame.
                </p>
              ) : null}
              {finished ? (
                <div className="run-state">
                  <p className="result-title">Run {finished.run.status}</p>
                  <dl className="telemetry-grid">
                    <div>
                      <dt>Duration</dt>
                      <dd className="data-value">{finished.summary.durationS.toFixed(2)} s</dd>
                    </div>
                    <div>
                      <dt>Distance</dt>
                      <dd className="data-value">{finished.summary.distanceM.toFixed(2)} m</dd>
                    </div>
                    <div>
                      <dt>Max position error</dt>
                      <dd className="data-value">
                        {finished.summary.maxPositionErrorM.toFixed(3)} m
                      </dd>
                    </div>
                    <div>
                      <dt>Events</dt>
                      <dd className="data-value">{finishedEvents}</dd>
                    </div>
                  </dl>
                </div>
              ) : null}
              <TelemetryHud frame={displayFrame} world={source.world} />
            </div>
          </section>
          <section
            className="panel inspector"
            data-testid="event-feed"
            aria-labelledby="event-title"
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Mission events</p>
                <h2 id="event-title">Event feed</h2>
              </div>
            </div>
            <div className="panel-body">
              <EventFeed
                runId={displayRun?.id ?? null}
                mode={viewMode}
                events={source.events}
                playheadS={source.playheadS}
                onSeek={replayView?.run ? replay.seekEvent : undefined}
              />
            </div>
          </section>
        </aside>
        <div id="saved-runs" ref={archiveRegion} className="run-archive-slot" tabIndex={-1}>
          <RunArchive
            list={archive.list}
            detail={archive.detail}
            selectedRunId={archive.selectedRunId}
            activeRunId={live.activeRun?.id ?? null}
            replayRequest={replayRequest}
            onRefresh={() => void refreshArchive(true)}
            onSelectRun={selectArchiveRun}
            onOpenReplay={(detail) => void openArchiveReplay(detail)}
            onExport={() => void refreshArchive()}
            onDeleteRun={deleteArchiveRun}
          />
        </div>
      </main>
    </div>
  )
}
