import { useRef, useState } from 'react'
import type { ConnectionStatus } from '../../hooks/useLiveSocket'
import type {
  RunMeta,
  RunStatus,
  ScenarioInfo,
  StartRunRequest,
  TelemetryFrame,
} from '../../types/generated'
import { ScenarioLibrary } from './ScenarioLibrary'
import {
  formatMetric,
  launchRequest,
  LIVE_SPEEDS,
  type CatalogState,
  type MissionMode,
} from './missionModel'
import './mission.css'

interface MissionControlsProps {
  scenarios: readonly ScenarioInfo[]
  catalogState: CatalogState
  activeRun: RunMeta | null
  runStatus?: RunStatus | null
  frame: TelemetryFrame | null
  speed: number
  connection: ConnectionStatus
  stale: boolean
  pending: boolean
  error: string | null
  mode: MissionMode
  onModeChange(mode: MissionMode): void
  onLaunch(input: StartRunRequest): Promise<void>
  onStop(): Promise<void>
  onSpeed(speed: number): Promise<void>
  onRetryCatalog?(): void
}

export function MissionControls(props: MissionControlsProps) {
  const {
    scenarios,
    catalogState,
    activeRun,
    runStatus,
    frame,
    speed,
    connection,
    stale,
    pending,
    error,
    mode,
    onModeChange,
    onLaunch,
    onStop,
    onSpeed,
    onRetryCatalog,
  } = props
  const [chosenScenario, setChosenScenario] = useState<string | null>(null)
  const [nextSpeed, setNextSpeed] = useState<number | undefined>()
  const [action, setAction] = useState<'launch' | 'stop' | 'speed' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const actionLock = useRef(false)
  const busy = pending || action !== null
  const selected = scenarios.some((s) => s.id === chosenScenario)
    ? chosenScenario
    : (scenarios[0]?.id ?? '')
  const online = connection === 'online'
  const replay = mode === 'replay'
  const blockLaunch = replay
    ? 'Return to Live to start a scenario.'
    : !online
      ? 'Connect to the simulator to launch a scenario.'
      : activeRun
        ? 'Stop the active run before launching another scenario.'
        : null

  const perform = async (kind: 'launch' | 'stop' | 'speed', fn: () => Promise<void>) => {
    if (pending || actionLock.current) return false
    actionLock.current = true
    setAction(kind)
    setActionError(null)
    try {
      await fn()
      return true
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'The simulator did not confirm the request.',
      )
      return false
    } finally {
      actionLock.current = false
      setAction(null)
    }
  }
  const launch = async (request: StartRunRequest) => {
    if (blockLaunch || catalogState !== 'ready') return false
    const started = await perform('launch', () => onLaunch(request))
    if (started) {
      setChosenScenario(request.scenarioId)
      setNextSpeed(undefined)
    }
    return started
  }
  const controlSpeed = activeRun ? speed : (nextSpeed ?? speed)
  const rates: readonly number[] = LIVE_SPEEDS.some((rate) => rate === controlSpeed)
    ? LIVE_SPEEDS
    : [controlSpeed, ...LIVE_SPEEDS].sort((a, b) => a - b)
  const liveFrame = activeRun && frame?.runId === activeRun.id ? frame : null
  const state = activeRun
    ? !online
      ? 'Link unavailable'
      : stale
        ? 'Telemetry stale'
        : 'Running'
    : runStatus === 'completed'
      ? 'Completed'
      : runStatus === 'aborted'
        ? 'Aborted'
        : 'Idle'
  const errorText = actionError || error

  return (
    <div className="mission-controls">
      <div role="group" aria-label="View mode" className="mission-switch">
        <button
          className="button"
          type="button"
          data-testid="nav-mission"
          aria-pressed={!replay}
          onClick={() => onModeChange('live')}
        >
          Live
        </button>
        <button
          className="button"
          type="button"
          aria-pressed={replay}
          onClick={() => onModeChange('replay')}
        >
          Replay
        </button>
      </div>
      {!replay ? (
        <>
          <div className="mission-run-status">
            <span
              className="mission-tag"
              data-tone={activeRun && online && !stale ? 'good' : activeRun ? 'warn' : undefined}
              data-testid="status-pill"
            >
              {state}
            </span>
            {activeRun ? <span>{activeRun.scenarioName}</span> : null}
            <span className="mission-clock" data-testid="live-clock" aria-label="Simulation time">
              {formatMetric(liveFrame?.t, 2)}
              {liveFrame ? ' s' : ''}
            </span>
          </div>
          <div className="mission-control-grid">
            <label>
              Scenario
              <select
                aria-label="Scenario"
                value={activeRun?.scenarioId ?? selected ?? ''}
                disabled={catalogState !== 'ready' || !selected || Boolean(activeRun) || busy}
                onChange={(event) => setChosenScenario(event.target.value)}
              >
                {!selected ? (
                  <option value="">
                    {catalogState === 'loading' ? 'Loading scenarios…' : 'No scenario'}
                  </option>
                ) : null}
                {scenarios.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>
                    {scenario.name}
                  </option>
                ))}
                {activeRun && !scenarios.some((s) => s.id === activeRun.scenarioId) ? (
                  <option value={activeRun.scenarioId}>{activeRun.scenarioName}</option>
                ) : null}
              </select>
            </label>
            <label>
              {activeRun ? 'Live speed' : 'Next run speed'}
              <select
                aria-label={activeRun ? 'Live speed' : 'Next run speed'}
                value={controlSpeed}
                disabled={busy || !online}
                onChange={(event) => {
                  const rate = Number(event.target.value)
                  if (activeRun) void perform('speed', () => onSpeed(rate))
                  else setNextSpeed(rate)
                }}
              >
                {rates.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}×
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mission-actions">
            {activeRun ? (
              <button
                className="button button-secondary"
                type="button"
                data-testid="btn-stop"
                disabled={busy || !online}
                onClick={() => void perform('stop', onStop)}
              >
                {action === 'stop' ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button
                className="button button-primary"
                type="button"
                disabled={!selected || Boolean(blockLaunch) || busy || catalogState !== 'ready'}
                onClick={() => selected && void launch(launchRequest(selected, '', nextSpeed))}
              >
                {action === 'launch' ? 'Starting…' : 'Start run'}
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="mission-note">Open a saved run from Run Archive.</p>
      )}
      <ScenarioLibrary
        scenarios={scenarios}
        catalogState={catalogState}
        activeScenarioId={activeRun?.scenarioId ?? null}
        blockedReason={blockLaunch}
        pending={busy}
        nextSpeed={nextSpeed}
        onLaunch={launch}
        onRetryCatalog={onRetryCatalog}
        error={errorText}
      />
      {errorText ? (
        <p className="mission-error" role="alert">
          {errorText}
        </p>
      ) : null}
    </div>
  )
}
