import { useRef, useState } from 'react'
import type { ConnectionStatus } from '../../hooks/useLiveSocket'
import type {
  RunMeta,
  RunStatus,
  ScenarioInfo,
  StartRunRequest,
  TelemetryFrame,
} from '../../types/generated'
import { launchRequest, LIVE_SPEEDS, type CatalogState, type MissionMode } from './missionModel'

export interface MissionControlsProps {
  scenarios: readonly ScenarioInfo[]
  catalogState: CatalogState
  activeRun: RunMeta | null
  runStatus?: RunStatus | null
  frame: TelemetryFrame | null
  speed: number
  hasLiveSnapshot?: boolean
  connection: ConnectionStatus
  stale: boolean
  pending: boolean
  error: string | null
  mode: MissionMode
  hasSavedRun?: boolean
  onModeChange(mode: MissionMode): void
  onLaunch(input: StartRunRequest): Promise<void>
  onStop(): Promise<void>
  onRestart?(runId: string): Promise<void>
  onSpeed(speed: number): Promise<void>
  onRetryCatalog?(): void
}

export function useMissionControls(props: MissionControlsProps) {
  const {
    scenarios,
    catalogState,
    activeRun,
    runStatus,
    frame,
    speed,
    connection,
    hasLiveSnapshot = true,
    stale,
    pending,
    error,
    mode,
    onLaunch,
    onStop,
    onRestart,
    onSpeed,
  } = props
  const [chosenScenario, setChosenScenario] = useState<string | null>(null)
  const [nextSpeed, setNextSpeed] = useState<number | undefined>()
  type RunAction = 'launch' | 'stop' | 'restart' | 'speed'
  const [action, setAction] = useState<RunAction | null>(null)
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
    : !online || !hasLiveSnapshot
      ? 'Connect to the simulator to launch a scenario.'
      : activeRun
        ? 'Stop the active run before launching another scenario.'
        : null

  const canRestart = Boolean(
    activeRun && online && hasLiveSnapshot && !stale && !replay && onRestart,
  )

  const perform = async (kind: RunAction, fn: () => Promise<void>) => {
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
  const known = online && hasLiveSnapshot
  const status = replay
    ? { label: 'Replay', tone: 'replay' }
    : activeRun
      ? !known || stale
        ? { label: 'Last known: running', tone: 'warn' }
        : { label: 'Running', tone: 'active' }
      : runStatus === 'completed'
        ? { label: 'Completed', tone: 'good' }
        : runStatus === 'aborted'
          ? { label: 'Aborted', tone: 'warn' }
          : !known || stale
            ? { label: 'Awaiting simulator', tone: 'quiet' }
            : catalogState === 'ready' && selected
              ? { label: 'Ready', tone: 'quiet' }
              : { label: 'Idle', tone: 'quiet' }
  const errorText = actionError || error

  return {
    ...props,
    selected,
    setChosenScenario,
    nextSpeed,
    action,
    busy,
    online,
    replay,
    blockLaunch,
    launch,
    controlSpeed,
    rates,
    liveFrame,
    status,
    errorText,
    canRestart,
    restart: () => {
      if (canRestart && activeRun && onRestart) {
        void perform('restart', () => onRestart(activeRun.id))
      }
    },
    stop: () => {
      if (activeRun && online && !replay) void perform('stop', onStop)
    },
    start: () => {
      if (selected) void launch(launchRequest(selected, '', nextSpeed))
    },
    changeSpeed: (rate: number) => {
      if (replay || busy || !online || !LIVE_SPEEDS.some((speed) => speed === rate)) return
      if (activeRun) void perform('speed', () => onSpeed(rate))
      else setNextSpeed(rate)
    },
  }
}

export type MissionController = ReturnType<typeof useMissionControls>
