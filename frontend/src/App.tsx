import { Activity, Archive, CirclePlay, CircleStop, Radio, Waypoints } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { HintTooltip, MetricValue } from './components/ShellPrimitives'
import { TwinViewport } from './components/TwinViewport'
import { useLiveSocket } from './hooks/useLiveSocket'
import { api, ApiError } from './lib/api'
import { createDashboardStore, type DashboardStore } from './state/dashboardStore'
import type { RunListItem, ScenarioInfo, TelemetryFrame, WorldSnapshot } from './types/generated'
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

function formatPose(frame: TelemetryFrame): string {
  const headingDeg = ((frame.pose.theta * 180) / Math.PI).toFixed(0)
  return (
    'x ' + frame.pose.x.toFixed(2) + ' · y ' + frame.pose.y.toFixed(2) + ' · θ ' + headingDeg + '°'
  )
}

function formatStartedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
}

function Viewport({ store, world }: { store: DashboardStore; world: WorldSnapshot | null }) {
  const { live, liveSpeed, archive, history } = useSyncExternalStore(
    store.subscribeRaw,
    store.getRaw,
  )
  const saved = live.activeRun ? null : archive
  const run = live.activeRun ?? saved?.detail ?? live.finished?.run
  return (
    <TwinViewport
      frame={saved ? (saved.frames.frames.at(-1) ?? null) : live.frame}
      world={run?.world ?? world}
      speed={saved?.detail.speed ?? liveSpeed}
      history={saved ? saved.frames.frames : history}
    />
  )
}

export default function App() {
  const [store] = useState(createDashboardStore)
  const { live, liveSpeed, archive, connection, stale, displayMode } = useSyncExternalStore(
    store.subscribeHud,
    store.getHud,
  )
  const [scenarios, setScenarios] = useState<ScenarioInfo[]>([])
  const [runs, setRuns] = useState<RunListItem[]>([])
  const [world, setWorld] = useState<WorldSnapshot | null>(null)
  const [scenarioId, setScenarioId] = useState('')
  const [catalogState, setCatalogState] = useState<LoadState>('loading')
  const [archiveState, setArchiveState] = useState<LoadState>('loading')
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [commandError, setCommandError] = useState<string | null>(null)
  const [actionPending, setActionPending] = useState(false)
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
      setScenarioId((current) => current || scenarioList[0]?.id || '')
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

  const handleStart = async () => {
    if (!scenarioId) return
    setActionPending(true)
    setCommandError(null)
    archiveRequest.current += 1
    setArchivePending(null)
    store.selectArchive(null)
    try {
      await api.startRun({ scenarioId })
    } catch (error) {
      setCommandError(describeError(error))
    } finally {
      setActionPending(false)
    }
  }

  const handleStop = async () => {
    setActionPending(true)
    setCommandError(null)
    try {
      await api.stopRun()
    } catch (error) {
      setCommandError(describeError(error))
    } finally {
      setActionPending(false)
    }
  }

  const handleSelectRun = async (runId: string) => {
    const version = ++archiveRequest.current
    setArchivePending(runId)
    setArchiveError(null)
    try {
      const [detail, frames] = await Promise.all([api.getRun(runId), api.getFrames(runId)])
      if (archiveRequest.current === version) store.selectArchive({ detail, frames })
    } catch (error) {
      if (archiveRequest.current === version) setArchiveError(describeError(error))
    } finally {
      if (archiveRequest.current === version) setArchivePending(null)
    }
  }

  const archiveLastFrame = archive?.frames.frames.at(-1) ?? null
  const displayRun = live.activeRun ?? archive?.detail ?? live.finished?.run
  const displayFrame = !live.activeRun && archive ? archiveLastFrame : live.frame
  const speed = !live.activeRun && archive ? archive.detail.speed : liveSpeed
  const time = displayFrame ? displayFrame.t.toFixed(2) + ' s' : null
  const mode = { live: 'Live run', saved: 'Saved view', idle: 'Idle' }[displayMode]
  const connectionLabel =
    stale && connection === 'online' ? 'Telemetry stale' : CONNECTION_LABELS[connection]
  const finished = live.finished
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
          <button
            type="button"
            className="button button-primary"
            onClick={() => void handleStart()}
            disabled={!scenarioId || actionPending || connection === 'offline'}
          >
            <CirclePlay aria-hidden="true" size={15} /> Start run
          </button>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => void handleStop()}
            disabled={!live.activeRun || actionPending || connection === 'offline'}
          >
            <CircleStop aria-hidden="true" size={15} /> Stop
          </button>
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
            <Viewport store={store} world={world} />
            <div className="stage-caption">
              <span>{displayRun?.scenarioName ?? 'Arena overview'}</span>
              <span className="data-value">{time ? 't = ' + time : 'Idle'}</span>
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
            <p className="hint">The archive retains a summary and telemetry for completed runs.</p>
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
              <label className="field-label" htmlFor="scenario-select">
                Scenario
              </label>
              <select
                id="scenario-select"
                className="scenario-select"
                value={scenarioId}
                onChange={(event) => setScenarioId(event.target.value)}
                disabled={!scenarios.length}
              >
                {!scenarios.length ? (
                  <option value="">
                    {catalogState === 'loading' ? 'Loading scenarios…' : 'No scenarios available'}
                  </option>
                ) : null}
                {scenarios.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>
                    {scenario.name}
                  </option>
                ))}
              </select>
              {catalogError ? (
                <div className="error" role="alert">
                  <p>Scenarios unavailable: {catalogError}</p>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => {
                      setCatalogState('loading')
                      setCatalogError(null)
                      void loadCatalog()
                    }}
                  >
                    Try again
                  </button>
                </div>
              ) : null}
              {commandError ? (
                <p className="error" role="alert">
                  {commandError}
                </p>
              ) : null}
              {stale ? (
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
              {live.activeRun && live.frame ? (
                <dl className="telemetry-grid">
                  <div>
                    <dt>Status</dt>
                    <dd>{live.frame.status}</dd>
                  </div>
                  <div>
                    <dt>Frame</dt>
                    <dd className="data-value">{'#' + live.frame.seq}</dd>
                  </div>
                  <div>
                    <dt>Pose</dt>
                    <dd className="data-value">{formatPose(live.frame)}</dd>
                  </div>
                  <div>
                    <dt>Position error</dt>
                    <dd className="data-value">{live.frame.error.positionM.toFixed(3)} m</dd>
                  </div>
                  <div>
                    <dt>Battery</dt>
                    <dd className="data-value">{live.frame.sensors.battery.socPct.toFixed(1)}%</dd>
                  </div>
                  <div>
                    <dt>Missed frames</dt>
                    <dd className="data-value">{live.missedFrames}</dd>
                  </div>
                </dl>
              ) : live.activeRun ? (
                <p className="hint" role="status">
                  Waiting for the first telemetry frame…
                </p>
              ) : finished ? (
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
              ) : (
                <p className="hint">Twin idle. Start a run to stream telemetry.</p>
              )}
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
                <h2 id="event-title">Latest event</h2>
              </div>
            </div>
            <div className="panel-body">
              {live.lastEvent ? (
                <p className="event-line">
                  <span className="data-value">{live.lastEvent.t.toFixed(2)} s</span> ·{' '}
                  {live.lastEvent.message}
                </p>
              ) : (
                <p className="hint">No events received.</p>
              )}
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
                    · {archive.frames.frames.length} frame
                    {archive.frames.frames.length === 1 ? '' : 's'} · {archive.detail.events.length}{' '}
                    event{archive.detail.events.length === 1 ? '' : 's'}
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
