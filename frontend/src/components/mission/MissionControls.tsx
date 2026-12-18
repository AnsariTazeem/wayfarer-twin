import { ArrowLeft, CirclePlay, CircleStop, History, Pause, Play, RotateCcw } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ReplayState, ReplayStore } from '../../replay/replayStore'
import { OptionPicker } from '../OptionPicker'
import { formatMetric } from './missionModel'
import type { MissionController } from './useMissionControls'
import './mission.css'
import './mission-desk.css'
import './mission-setup.css'
import '../arena-button.css'
import './arena-actions.css'

export type CanvasReplayNotice = {
  status: 'loading' | 'empty' | 'error'
  message: string
}

export function MissionActions({
  control,
  replayControls,
  canvasReplayNotice,
  canReplay = true,
  fitButton,
}: {
  control: MissionController
  replayControls?: { store: ReplayStore; state: ReplayState }
  canvasReplayNotice?: CanvasReplayNotice | null
  canReplay?: boolean
  fitButton?: ReactNode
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
    restart,
    canRestart,
  } = control
  return (
    <div className="arena-run-actions" role="group" aria-label="Arena run controls">
      {fitButton}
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
        {activeRun && !replay ? (
          <button
            className="arena-button"
            type="button"
            title="Restart this live run from the beginning"
            disabled={busy || !canRestart}
            onClick={restart}
          >
            <RotateCcw aria-hidden="true" size={15} />
            {action === 'restart' ? 'Restarting…' : 'Replay'}
          </button>
        ) : (
          <button
            className="arena-button"
            type="button"
            title={replay ? undefined : 'Replay the latest saved run'}
            disabled={!canReplay}
            aria-disabled={canvasReplayNotice?.status === 'loading' || undefined}
            onClick={() => {
              if (canvasReplayNotice?.status !== 'loading') onModeChange(replay ? 'live' : 'replay')
            }}
          >
            {replay ? (
              <ArrowLeft size={15} aria-hidden="true" />
            ) : (
              <History size={15} aria-hidden="true" />
            )}
            {replay ? 'Back to arena' : 'Replay'}
          </button>
        )}
      </div>
      {!replay && canvasReplayNotice && (
        <p
          className="arena-replay-notice"
          data-tone={canvasReplayNotice.status}
          role={canvasReplayNotice.status === 'error' ? 'alert' : 'status'}
        >
          {canvasReplayNotice.message}
        </p>
      )}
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

export function MissionSetup({ control }: { control: MissionController }) {
  const {
    scenarios,
    catalogState,
    activeRun,
    selected,
    setChosenScenario,
    busy,
    online,
    replay,
    controlSpeed,
    rates,
    changeSpeed,
  } = control
  if (replay) return null
  return (
    <div className="mission-setup" role="group" aria-label="Run setup">
      <OptionPicker
        label="Scenario"
        value={activeRun?.scenarioId ?? selected ?? ''}
        disabled={catalogState !== 'ready' || !selected || Boolean(activeRun) || busy}
        onChange={setChosenScenario}
        options={[
          ...(!selected
            ? [
                {
                  value: '',
                  label:
                    catalogState === 'loading'
                      ? 'Loading scenarios.'
                      : catalogState === 'error'
                        ? 'Scenarios unavailable'
                        : 'No scenarios available',
                },
              ]
            : []),
          ...scenarios.map((scenario) => ({ value: scenario.id, label: scenario.name })),
          ...(activeRun && !scenarios.some((scenario) => scenario.id === activeRun.scenarioId)
            ? [{ value: activeRun.scenarioId, label: activeRun.scenarioName }]
            : []),
        ]}
      />
      <OptionPicker
        label={activeRun ? 'Live speed' : 'Next run speed'}
        align="end"
        value={String(controlSpeed)}
        disabled={busy || !online}
        onChange={(rate) => changeSpeed(Number(rate))}
        options={rates.map((rate) => ({ value: String(rate), label: rate + '\u00d7' }))}
      />
    </div>
  )
}

export function MissionControls({
  control,
  compact = false,
}: {
  control: MissionController
  compact?: boolean
}) {
  const { replay, liveFrame, status, errorText, hasSavedRun } = control
  return (
    <div className={'mission-controls mission-desk' + (compact ? ' mission-desk--compact' : '')}>
      <div className="mission-run-status">
        <div>
          <span className="desk-label">Run status</span>
          <span
            className="mission-run-badge"
            data-tone={status.tone}
            role="status"
            aria-label="Simulator status"
            data-testid="status-pill"
          >
            <i aria-hidden="true" />
            {status.label}
          </span>
        </div>
        {!compact && !replay && (
          <div>
            <span className="desk-label">Sim time</span>
            <span className="mission-clock" data-testid="live-clock" aria-label="Simulation time">
              {formatMetric(liveFrame?.t, 2)}
              {liveFrame ? ' s' : ''}
            </span>
          </div>
        )}
      </div>
      {replay && !hasSavedRun && <p className="mission-note">Open a saved run from Run Archive.</p>}
      {errorText ? (
        <p className="mission-error" role="alert">
          {errorText}
        </p>
      ) : null}
    </div>
  )
}
