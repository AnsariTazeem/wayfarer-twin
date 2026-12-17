import { useCallback, useEffect, useReducer, useState } from 'react'

import { TwinViewport } from './components/TwinViewport'
import { useLiveSocket } from './hooks/useLiveSocket'
import { api, ApiError } from './lib/api'
import { FrameJournal } from './lib/frameJournal'
import { initialLiveState, reduceLive } from './lib/wsReducer'
import type {
  FramesResponse,
  RunDetail,
  RunListItem,
  ScenarioInfo,
  TelemetryFrame,
  WorldSnapshot,
} from './types/generated'

const CONNECTION_LABELS: Record<string, string> = {
  connecting: 'Connecting',
  online: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
}

interface ArchiveSelection {
  detail: RunDetail
  frames: FramesResponse
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error) return error.message
  return 'Unexpected error'
}

function formatPose(frame: TelemetryFrame): string {
  const headingDeg = ((frame.pose.theta * 180) / Math.PI).toFixed(0)
  return `x ${frame.pose.x.toFixed(2)} · y ${frame.pose.y.toFixed(2)} · θ ${headingDeg}°`
}

function formatStartedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

export default function App() {
  const [scenarios, setScenarios] = useState<ScenarioInfo[]>([])
  const [runs, setRuns] = useState<RunListItem[]>([])
  const [world, setWorld] = useState<WorldSnapshot | null>(null)
  const [scenarioId, setScenarioId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [actionPending, setActionPending] = useState(false)
  const [archive, setArchive] = useState<ArchiveSelection | null>(null)
  const [live, dispatch] = useReducer(reduceLive, initialLiveState)
  const [journal] = useState(() => new FrameJournal())
  const connection = useLiveSocket(
    useCallback(
      (message: { type: string }) => {
        journal.ingest(message)
        dispatch(message)
        if (message.type === 'run_finished') {
          void api
            .listRuns()
            .then((savedRuns) => setRuns(savedRuns))
            .catch((loadError: unknown) => setError(describeError(loadError)))
        }
      },
      [dispatch, journal],
    ),
  )

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const [scenarioList, worldSnapshot] = await Promise.all([api.scenarios(), api.world()])
        if (cancelled) return
        setScenarios(scenarioList)
        setWorld(worldSnapshot)
        setScenarioId((current) => current || scenarioList[0]?.id || '')
      } catch (loadError) {
        if (!cancelled) setError(describeError(loadError))
      }
      try {
        const savedRuns = await api.listRuns()
        if (!cancelled) setRuns(savedRuns)
      } catch (loadError) {
        if (!cancelled) setError(describeError(loadError))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const handleStart = async () => {
    if (!scenarioId) return
    setActionPending(true)
    setError(null)
    setArchive(null)
    try {
      await api.startRun({ scenarioId })
    } catch (startError) {
      setError(describeError(startError))
    } finally {
      setActionPending(false)
    }
  }

  const handleStop = async () => {
    setActionPending(true)
    setError(null)
    try {
      await api.stopRun()
    } catch (stopError) {
      setError(describeError(stopError))
    } finally {
      setActionPending(false)
    }
  }

  const handleSelectRun = async (runId: string) => {
    setError(null)
    try {
      const [detail, frames] = await Promise.all([api.getRun(runId), api.getFrames(runId)])
      setArchive({ detail, frames })
    } catch (loadError) {
      setError(describeError(loadError))
    }
  }

  const archiveLastFrame = archive?.frames.frames.at(-1) ?? null
  const displayRun = live.activeRun ?? archive?.detail ?? live.finished?.run
  const displayFrame = !live.activeRun && archive ? archiveLastFrame : live.frame
  const displayWorld = displayRun?.world ?? world
  const speed = displayRun?.speed ?? 1
  const finishedEvents = live.finished
    ? live.finished.summary.eventCounts.info +
      live.finished.summary.eventCounts.warning +
      live.finished.summary.eventCounts.critical
    : 0

  return (
    <main className="app-shell">
      <header className="top-bar">
        <div>
          <p className="eyebrow">Digital Twin Dashboard</p>
          <h1>Wayfarer Twin</h1>
        </div>
        <span
          className={`connection-pill connection-${connection}`}
          role="status"
          aria-live="polite"
        >
          {CONNECTION_LABELS[connection] ?? connection}
        </span>
      </header>

      <div className="layout">
        <section className="panel stage-panel" aria-label="Live 3D twin">
          <TwinViewport
            frame={displayFrame}
            world={displayWorld}
            speed={speed}
            history={!live.activeRun && archive ? archive.frames.frames : journal.frames}
          />
          <div className="stage-caption">
            <span>{displayRun?.scenarioName ?? 'Arena overview'}</span>
            <span>{displayFrame ? `t = ${displayFrame.t.toFixed(2)} s` : 'idle'}</span>
          </div>
        </section>

        <aside className="sidebar">
          <section className="panel">
            <h2>Mission Control</h2>
            <label className="field-label" htmlFor="scenario-select">
              Scenario
            </label>
            <select
              id="scenario-select"
              className="scenario-select"
              value={scenarioId}
              onChange={(event) => setScenarioId(event.target.value)}
              disabled={scenarios.length === 0}
            >
              {scenarios.length === 0 ? <option value="">Loading scenarios…</option> : null}
              {scenarios.map((scenario) => (
                <option key={scenario.id} value={scenario.id}>
                  {scenario.name}
                </option>
              ))}
            </select>

            <div className="actions">
              <button
                type="button"
                className="button primary"
                onClick={() => void handleStart()}
                disabled={!scenarioId || actionPending}
              >
                Start run
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => void handleStop()}
                disabled={!live.activeRun || actionPending}
              >
                Stop
              </button>
            </div>

            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}

            {live.activeRun ? (
              <div className="run-state">
                <dl className="telemetry-grid">
                  <div>
                    <dt>Scenario</dt>
                    <dd>{live.activeRun.scenarioName}</dd>
                  </div>
                  <div>
                    <dt>Status</dt>
                    <dd>{live.frame ? live.frame.status : 'starting'}</dd>
                  </div>
                  <div>
                    <dt>Sim time</dt>
                    <dd>{live.frame ? `${live.frame.t.toFixed(2)} s` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Frame</dt>
                    <dd>{live.frame ? `#${live.frame.seq}` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Pose</dt>
                    <dd>{live.frame ? formatPose(live.frame) : '—'}</dd>
                  </div>
                  <div>
                    <dt>Position error</dt>
                    <dd>{live.frame ? `${live.frame.error.positionM.toFixed(3)} m` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Battery</dt>
                    <dd>{live.frame ? `${live.frame.sensors.battery.socPct.toFixed(1)}%` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Missed frames</dt>
                    <dd>{live.missedFrames}</dd>
                  </div>
                </dl>
                {live.lastEvent ? (
                  <p className="event-line">
                    {live.lastEvent.t.toFixed(2)} s · {live.lastEvent.message}
                  </p>
                ) : null}
              </div>
            ) : live.finished ? (
              <div className="run-state">
                <p className="result-title">Run {live.finished.run.status}</p>
                <dl className="telemetry-grid">
                  <div>
                    <dt>Duration</dt>
                    <dd>{live.finished.summary.durationS.toFixed(2)} s</dd>
                  </div>
                  <div>
                    <dt>Distance</dt>
                    <dd>{live.finished.summary.distanceM.toFixed(2)} m</dd>
                  </div>
                  <div>
                    <dt>Max position error</dt>
                    <dd>{live.finished.summary.maxPositionErrorM.toFixed(3)} m</dd>
                  </div>
                  <div>
                    <dt>Events</dt>
                    <dd>{finishedEvents}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p className="hint">Twin idle — launch a scenario to start streaming telemetry.</p>
            )}
          </section>

          <section className="panel">
            <h2>Saved runs</h2>
            {runs.length === 0 ? (
              <p className="hint">No saved runs yet. Finish or stop a run to archive it.</p>
            ) : (
              <ul className="run-list">
                {runs.map((run) => (
                  <li key={run.id}>
                    <button
                      type="button"
                      className={`run-item ${archive?.detail.id === run.id ? 'active' : ''}`}
                      onClick={() => void handleSelectRun(run.id)}
                    >
                      <span className="run-name">{run.scenarioName}</span>
                      <span className={`run-status status-${run.status}`}>{run.status}</span>
                      <span className="run-meta">
                        {formatStartedAt(run.startedAt)}
                        {run.durationS !== null ? ` · ${run.durationS.toFixed(2)} s` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {archive ? (
              <div className="archive-card" aria-live="polite">
                <p className="archive-title">{archive.detail.scenarioName}</p>
                <p className="hint">
                  {archive.detail.status}
                  {archive.detail.durationS !== null
                    ? ` · ${archive.detail.durationS.toFixed(2)} s`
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
          </section>
        </aside>
      </div>
    </main>
  )
}
