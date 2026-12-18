import { ArrowLeft, CirclePlay, CircleStop, History, Pause, Play } from 'lucide-react'
import type { ReplayState, ReplayStore } from '../../replay/replayStore'
import { ScenarioLibrary } from './ScenarioLibrary'
import { formatMetric } from './missionModel'
import type { MissionController } from './useMissionControls'
import './mission.css'
import './mission-desk.css'
import '../arena-button.css'
import './arena-actions.css'

export function MissionActions({
  control,
  replayControls,
}: {
  control: MissionController
  replayControls?: { store: ReplayStore; state: ReplayState }
}) {
  const {
    activeRun,
    replay,
    onModeChange,
    busy,
    online,
    action,
    selected,
    blockLaunch,
    catalogState,
    start,
    stop,
  } = control
  return (
    <div className="arena-run-actions" role="group" aria-label="Arena run controls">
      {replay ? (
        replayControls && (
          <ReplayPlayPause replay={replayControls.store} state={replayControls.state} />
        )
      ) : activeRun ? (
        <button
          className="arena-button"
          type="button"
          data-testid="btn-stop"
          disabled={busy || !online}
          onClick={stop}
        >
          <CircleStop aria-hidden="true" size={15} />
          {action === 'stop' ? 'Stopping…' : 'Stop'}
        </button>
      ) : (
        <button
          className="arena-button arena-button-primary"
          type="button"
          disabled={!selected || Boolean(blockLaunch) || busy || catalogState !== 'ready'}
          onClick={start}
        >
          <CirclePlay aria-hidden="true" size={15} />
          {action === 'launch' ? 'Starting…' : 'Start run'}
        </button>
      )}
      <div role="group" aria-label="View mode">
        <button
          className="arena-button"
          type="button"
          onClick={() => onModeChange(replay ? 'live' : 'replay')}
        >
          {replay ? (
            <ArrowLeft size={15} aria-hidden="true" />
          ) : (
            <History size={15} aria-hidden="true" />
          )}
          {replay ? 'Back to arena' : 'Replay'}
        </button>
      </div>
    </div>
  )
}

function ReplayPlayPause({ replay, state }: { replay: ReplayStore; state: ReplayState }) {
  const { source, playing } = state
  const playable =
    source !== null &&
    source.frames.length > 0 &&
    Number.isFinite(source.durationS) &&
    source.durationS > 0

  return (
    <button
      type="button"
      className="arena-button"
      data-testid="btn-play"
      disabled={!playable}
      onClick={replay.toggle}
    >
      {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
      {playing ? 'Pause' : 'Play'}
    </button>
  )
}

export function MissionControls({ control }: { control: MissionController }) {
  const {
    scenarios,
    catalogState,
    activeRun,
    stale,
    onRetryCatalog,
    selected,
    setChosenScenario,
    nextSpeed,
    busy,
    online,
    replay,
    blockLaunch,
    launch,
    controlSpeed,
    rates,
    liveFrame,
    state,
    errorText,
    changeSpeed,
    hasSavedRun,
  } = control
  return (
    <div className="mission-controls mission-desk">
      {!replay ? (
        <>
          <div className="mission-run-status">
            <div>
              <span className="desk-label">Simulator</span>
              <span
                className="mission-tag"
                data-tone={activeRun && online && !stale ? 'good' : activeRun ? 'warn' : undefined}
                role="status"
                aria-label="Simulator status"
                data-testid="status-pill"
              >
                {state}
              </span>
            </div>
            <div>
              <span className="desk-label">Sim time</span>
              <span className="mission-clock" data-testid="live-clock" aria-label="Simulation time">
                {formatMetric(liveFrame?.t, 2)}
                {liveFrame ? ' s' : ''}
              </span>
            </div>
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
                    {catalogState === 'loading'
                      ? 'Loading scenarios…'
                      : catalogState === 'error'
                        ? 'Scenarios unavailable'
                        : 'No scenarios available'}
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
                onChange={(event) => changeSpeed(Number(event.target.value))}
              >
                {rates.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}×
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      ) : (
        <p className="mission-note">
          {hasSavedRun ? 'Showing a saved run.' : 'Open a saved run from Run Archive.'}
        </p>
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
