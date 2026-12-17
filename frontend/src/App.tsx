import { Activity, Archive, Radio, Waypoints } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { HintTooltip, MetricValue } from './components/ShellPrimitives'
import { PlaybackBar } from './components/PlaybackBar'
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
import type { RunListItem, ScenarioInfo, StartRunRequest, WorldSnapshot } from './types/generated'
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

function formatStartedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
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
  const archive = replayState.source
  useReplayTransport(replay, viewMode === 'replay', replayState.playing)
  const [scenarios, setScenarios] = useState<ScenarioInfo[]>([])
  const [runs, setRuns] = useState<RunListItem[]>([])
  const [world, setWorld] = useState<WorldSnapshot | null>(null)
  const [catalogState, setCatalogState] = useState<LoadState>('loading')
  const [archiveState, setArchiveState] = useState<LoadState>('loading')
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [archivePending, setArchivePending] = useState<string | null>(null)
  const archiveRequest = useRef(0)
  const archiveListRequest = useRef(0)

  const refreshArchive = useCallback(async (active: () => boolean = () => true) => {
    const version = ++archiveListRequest.current
    const isCurrent = () => active() && archiveListRequest.current === version
    try {
      const entries = await api.listRuns()
      if (!isCurrent()) return
      setRuns(entries)
      setArchiveError(null)
      setArchiveState('ready')
    } catch (error) {
      if (!isCurrent()) return
      setArchiveError(describeError(error))
      setArchiveState('error')
    }
  }, [])

  const onLiveMessage = useCallback(
    (message: WsMessage) => {
      if (store.receive(message) && message.type === 'run_finished') void refreshArchive()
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
      void refreshArchive(active)
    })
    return () => {
      cancelled = true
      archiveRequest.current += 1
    }
  }, [loadCatalog, refreshArchive])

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
  const handleMode = (mode: ViewMode) => {
    if (mode === 'live') {
      archiveRequest.current += 1
      setArchivePending(null)
      replay.pause()
      store.setViewMode('live')
      return
    }
    if (store.getRaw().viewMode === 'replay') return
    store.setViewMode('replay')
    const id = replay.getSnapshot().source?.runId ?? runs[0]?.id
    if (id) void handleSelectRun(id)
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
    hasSavedRun: Boolean(archive),
    onModeChange: handleMode,
    onLaunch: handleStart,
    onStop: handleStop,
    onSpeed: handleSpeed,
    onRetryCatalog: retryCatalog,
  })

  const handleSelectRun = async (runId: string) => {
    const version = ++archiveRequest.current
    setArchivePending(runId)
    setArchiveError(null)
    try {
      const [detail, frames] = await Promise.all([api.getRun(runId), api.getFrames(runId)])
      if (archiveRequest.current !== version) return
      if (detail.id !== runId) throw new Error('The saved telemetry does not match this run.')
      const saved = makeReplaySource(detail, frames)
      replay.load(saved)
      store.setViewMode('replay')
    } catch (error) {
      if (archiveRequest.current === version) setArchiveError(describeError(error))
    } finally {
      if (archiveRequest.current === version) setArchivePending(null)
    }
  }

  const archiveLastFrame = archive?.frames.at(-1) ?? null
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
          <section className="panel stage-panel" aria-labelledby="arena-title">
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

          <section
            id="saved-runs"
            className="panel inspector"
            tabIndex={-1}
            aria-labelledby="archive-title"
            aria-busy={archiveState === 'loading' || archivePending !== null}
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Run archive</p>
                <h2 id="archive-title">Saved runs</h2>
              </div>
            </div>
            <div className="panel-body">
              {archiveError ? (
                <div className="error" role="alert">
                  <p>Archive unavailable: {archiveError}</p>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => {
                      setArchiveState('loading')
                      setArchiveError(null)
                      void refreshArchive()
                    }}
                  >
                    Reload archive
                  </button>
                </div>
              ) : archiveState === 'loading' ? (
                <p className="hint" role="status">
                  Loading saved runs…
                </p>
              ) : null}
              {runs.length ? (
                <ul className="run-list">
                  {runs.map((run) => (
                    <li key={run.id}>
                      <button
                        type="button"
                        className="run-item"
                        aria-pressed={archive?.detail.id === run.id}
                        disabled={archivePending === run.id}
                        onClick={() => void handleSelectRun(run.id)}
                      >
                        <span className="run-name">{run.scenarioName}</span>
                        <span className={'status-pill status-' + run.status}>{run.status}</span>
                        <span className="run-meta data-value">
                          {formatStartedAt(run.startedAt)}
                          {run.durationS !== null ? ' · ' + run.durationS.toFixed(2) + ' s' : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : archiveState === 'ready' ? (
                <p className="hint">No saved runs yet.</p>
              ) : null}
              {archive ? (
                <div className="archive-card" aria-live="polite">
                  <p className="archive-title">{archive.detail.scenarioName}</p>
                  <p className="hint">
                    {archive.detail.status}
                    {archive.detail.durationS !== null
                      ? ' · ' + archive.detail.durationS.toFixed(2) + ' s'
                      : ''}{' '}
                    · {archive.frames.length} frame
                    {archive.frames.length === 1 ? '' : 's'} · {archive.detail.events.length} event
                    {archive.detail.events.length === 1 ? '' : 's'}
                  </p>
                  {archiveLastFrame ? (
                    <p className="hint">
                      Last saved frame t = {archiveLastFrame.t.toFixed(2)} s · seq{' '}
                      {archiveLastFrame.seq}
                    </p>
                  ) : (
                    <p className="hint">No frames were saved for this run.</p>
                  )}
                </div>
              ) : null}
            </div>
          </section>
        </aside>
      </main>
    </div>
  )
}
