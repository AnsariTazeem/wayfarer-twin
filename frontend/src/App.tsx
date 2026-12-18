import { Archive, Box, Clock3, Crosshair, Gauge, Radio, RadioTower, Unplug, X } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react'

import { HintTooltip } from './components/ShellPrimitives'
import { WayfarerMark } from './components/brand/WayfarerMark'
import { WorkspaceAppearance } from './components/WorkspaceAppearance'
import './components/workspace-controls.css'
import './components/hosted-demo.css'
import { PlaybackBar } from './components/PlaybackBar'
import { RunArchive, useRunArchive, type ArchiveReplayRequest } from './components/archive'
import { MissionCharts } from './components/charts/MissionCharts'
import {
  MissionActions,
  MissionControls,
  MissionSetup,
  type CanvasReplayNotice,
} from './components/mission/MissionControls'
import { ScenarioLibraryFooter } from './components/mission/ScenarioLibrary'
import { TelemetryHud } from './components/mission/TelemetryHud'
import { formatMetric } from './components/mission/missionModel'
import { EventLocation } from './components/mission/EventFeed'
import { useMissionControls } from './components/mission/useMissionControls'
import { TwinViewport } from './components/TwinViewport'
import { useLiveSocket } from './hooks/useLiveSocket'
import { api as localApi, ApiError, createApi } from './lib/api'
import { accessMode } from './lib/hostedAccess'
import { HostedDemo, type HostedStudioState } from './components/HostedDemo'
import { createDashboardStore, type DashboardStore, type ViewMode } from './state/dashboardStore'
import { selectLiveDisplay, selectReplayDisplay, type DisplaySource } from './state/displaySource'
import { indexAtOrBefore, makeReplaySource, type ReplaySource } from './replay/replaySource'
import { createReplayStore, type ReplayState } from './replay/replayStore'
import { useReplayTransport } from './replay/useReplayTransport'
import type {
  Event as MissionEvent,
  RunDetail,
  ScenarioInfo,
  StartRunRequest,
  TelemetryFrame,
  WorldSnapshot,
} from './types/generated'
import type { WsMessage } from './types/ws'

const CONNECTION_LABELS = {
  connecting: 'Connecting',
  online: 'Online',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
}

const CONNECTION_ICONS = {
  connecting: RadioTower,
  online: Radio,
  reconnecting: Clock3,
  offline: Unplug,
}

type LoadState = 'loading' | 'ready' | 'error'
const FITTED_QUERY = '(min-width: 68rem) and (min-height: 34rem)'
const fittedSnapshot = () => window.matchMedia?.(FITTED_QUERY).matches ?? false
const subscribeFitted = (callback: () => void) => {
  const query = window.matchMedia?.(FITTED_QUERY)
  query?.addEventListener('change', callback)
  return () => query?.removeEventListener('change', callback)
}

function StudioDialog({
  dialogRef,
  id,
  title,
  children,
  onClose,
}: {
  dialogRef: RefObject<HTMLDialogElement>
  id: string
  title: string
  children: ReactNode
  onClose: () => void
}) {
  return (
    <dialog
      className={'mission-dialog studio-dialog studio-dialog--' + id}
      ref={dialogRef}
      id={id}
      aria-labelledby={id + '-title'}
      onClose={onClose}
    >
      <header className="mission-dialog-head">
        <h2 id={id + '-title'}>{title}</h2>
        <button
          type="button"
          className="button button-secondary"
          onClick={() => dialogRef.current?.close()}
        >
          <X aria-hidden="true" size={16} /> Close
        </button>
      </header>
      {children}
    </dialog>
  )
}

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
type FrameIdentity = Pick<TelemetryFrame, 'runId' | 'seq'>
interface EventSelection {
  source: ReplaySource
  event: MissionEvent
  seekVersion: number
  frame: TelemetryFrame | null
  located: boolean
}

function isCurrentEvent(
  selection: EventSelection | null,
  state: ReplayState,
  mode: ViewMode,
): selection is EventSelection {
  return (
    selection !== null &&
    mode === 'replay' &&
    state.source === selection.source &&
    !state.playing &&
    state.seekVersion === selection.seekVersion &&
    state.playheadS === selection.event.t
  )
}

function reading(value: number | null | undefined, precision: number, unit: string) {
  return value != null && Number.isFinite(value) ? formatMetric(value, precision) + unit : '—'
}

function ArenaReadings({ source }: { source: DisplaySource }) {
  const frame = source.frame
  return (
    <dl
      className="studio-viewport-readings"
      aria-label="Arena readings"
      data-frame-seq={frame?.seq}
    >
      <div>
        <dt>
          <Clock3 aria-hidden="true" size={12} /> Time
        </dt>
        <dd data-testid="arena-time">{reading(source.playheadS ?? frame?.t, 2, ' s')}</dd>
      </div>
      <div>
        <dt>
          <Gauge aria-hidden="true" size={12} /> Speed
        </dt>
        <dd>{reading(frame?.velocity.v, 2, ' m/s')}</dd>
      </div>
      <div>
        <dt title="Position error">
          <Crosshair aria-hidden="true" size={12} /> Pos. error
        </dt>
        <dd>{reading(frame?.error.positionM, 3, ' m')}</dd>
      </div>
    </dl>
  )
}

function Viewport({
  store,
  world,
  replayView,
  locatedFrame,
  overlayActions,
}: PaneProps & {
  locatedFrame: FrameIdentity | null
  overlayActions?: ReactNode | ((fitButton: ReactNode) => ReactNode)
}) {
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
      locatedFrame={locatedFrame}
      overlayActions={overlayActions}
      overlayReadings={<ArenaReadings source={source} />}
    />
  )
}

function ChartPane({
  store,
  world,
  replayView,
  onSeek,
  compact,
}: PaneProps & { onSeek?: (seconds: number) => void; compact?: boolean }) {
  // A 4× run delivers up to 80 wire samples/s. The full journal and arena stay raw;
  // plot rendering follows the 10 Hz instrument publication, not every append.
  const published = useSyncExternalStore(store.subscribeHud, store.getHud)
  const source = replayView ?? selectLiveDisplay(published, world)
  return (
    <MissionCharts
      key={(replayView ? 'replay' : 'live') + ':' + (source.run?.id ?? 'no-run')}
      frames={source.history}
      frameVersion={source.history.at(-1)?.seq ?? -1}
      events={source.events}
      timeS={source.playheadS ?? source.frame?.t ?? null}
      displayFrame={source.frame}
      onSeek={onSeek}
      compact={compact}
    />
  )
}

const unavailableApi = createApi({ origin: '', getToken: () => null })

export default function App({
  backendOrigin = import.meta.env.VITE_WAYFARER_BACKEND_ORIGIN,
}: { backendOrigin?: unknown } = {}) {
  const mode = accessMode(backendOrigin)
  if (mode.kind === 'invalid') {
    return (
      <Studio
        hosted={{
          connection: null,
          notice: { status: 'error', message: 'The simulator connection is not configured.' },
        }}
      />
    )
  }
  if (mode.kind === 'local') return <Studio />
  return <HostedDemo key={mode.origin} origin={mode.origin} view={Studio} />
}

function Studio({ hosted }: { hosted?: HostedStudioState }) {
  const simulatorReady = hosted === undefined || Boolean(hosted.connection)
  const api = hosted ? (hosted.connection?.api ?? unavailableApi) : localApi
  const fitted = useSyncExternalStore(subscribeFitted, fittedSnapshot)
  const [store] = useState(createDashboardStore)
  const snapshot = useSyncExternalStore(store.subscribeHud, store.getHud)
  const { live, liveSpeed, connection, stale, viewMode } = snapshot
  const [replay] = useState(createReplayStore)
  const replayState = useSyncExternalStore(replay.subscribe, replay.getSnapshot)
  const savedReplay = replayState.source
  const [selection, setSelection] = useState<EventSelection | null>(null)
  const selected = isCurrentEvent(selection, replayState, viewMode) ? selection : null
  useReplayTransport(replay, viewMode === 'replay', replayState.playing)
  const [scenarios, setScenarios] = useState<ScenarioInfo[]>([])
  const [world, setWorld] = useState<WorldSnapshot | null>(null)
  const [catalogState, setCatalogState] = useState<LoadState>('loading')
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const archive = useRunArchive(api, simulatorReady)
  const refreshArchive = archive.refresh
  const [replayRequest, setReplayRequest] = useState<ArchiveReplayRequest | null>(null)
  const [canvasReplayNotice, setCanvasReplayNotice] = useState<CanvasReplayNotice | null>(null)
  const replayLoad = useRef<{
    version: number
    runId: string | null
    intent: 'archive' | 'latest' | null
  }>({ version: 0, runId: null, intent: null })
  const archiveDialog = useRef<HTMLDialogElement>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const showArchive = () => {
    const dialog = archiveDialog.current
    if (!simulatorReady || !dialog || dialog.open) return
    cancelReplayLoad()
    dialog.showModal()
    setArchiveOpen(true)
  }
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
  useLiveSocket(onLiveMessage, store.setConnection, hosted?.connection?.openSocket, simulatorReady)
  useEffect(() => () => store.dispose(), [store])

  const loadCatalog = useCallback(
    async (active: () => boolean = () => true) => {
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
    },
    [api],
  )

  useEffect(() => {
    if (!simulatorReady) return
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
  }, [loadCatalog, simulatorReady])

  const handleStart = async (input: StartRunRequest) => {
    cancelReplayLoad()
    await api.startRun(input)
  }
  const handleStop = async () => {
    cancelReplayLoad()
    await api.stopRun()
  }
  const handleRestart = async (runId: string) => {
    if (store.getRaw().live.activeRun?.id !== runId) {
      throw new Error('That run is no longer active.')
    }
    cancelReplayLoad()
    await api.restartRun({ runId })
  }
  const handleSpeed = async (speed: number) => {
    const id = store.getRaw().live.activeRun?.id
    if (!id) return
    const result = await api.setSpeed(speed)
    store.confirmLiveSpeed(id, result.speed)
  }
  const cancelReplayLoad = () => {
    replayLoad.current = { version: replayLoad.current.version + 1, runId: null, intent: null }
    setReplayRequest(null)
    setCanvasReplayNotice(null)
  }
  const openLatestReplay = async () => {
    if (!simulatorReady || replayLoad.current.intent === 'latest' || archiveDialog.current?.open)
      return
    const version = replayLoad.current.version + 1
    replayLoad.current = { version, runId: null, intent: 'latest' }
    setCanvasReplayNotice({ status: 'loading', message: 'Loading latest replay…' })
    const current = () => replayLoad.current.version === version
    try {
      // The archive endpoint orders completed recordings newest-first and hides the active run.
      const latest = (await api.listRuns()).find((run) => run.status !== 'running')
      if (!current()) return
      if (!latest) {
        setCanvasReplayNotice({ status: 'empty', message: 'No saved runs to replay yet.' })
        return
      }
      replayLoad.current.runId = latest.id
      const [detail, frames] = await Promise.all([api.getRun(latest.id), api.getFrames(latest.id)])
      if (!current()) return
      if (detail.id !== latest.id) throw new Error('The saved details do not match the latest run.')
      const saved = makeReplaySource(detail, frames)
      if (saved.frames.length === 0 || saved.durationS <= 0) {
        throw new Error('No playable telemetry was saved for this run.')
      }
      setSelection(null)
      replay.load(saved)
      store.setViewMode('replay')
      setCanvasReplayNotice(null)
      arenaRegion.current?.focus({ preventScroll: true })
    } catch (error) {
      if (current()) {
        setCanvasReplayNotice({
          status: 'error',
          message: 'Latest replay unavailable: ' + describeError(error),
        })
      }
    } finally {
      if (current()) replayLoad.current = { version, runId: null, intent: null }
    }
  }
  const handleMode = (mode: ViewMode) => {
    if (mode === 'live') {
      setSelection(null)
      cancelReplayLoad()
      replay.pause()
      store.setViewMode('live')
    } else if (store.getRaw().viewMode !== 'replay' && !store.getRaw().live.activeRun) {
      void openLatestReplay()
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
    hasLiveSnapshot: snapshot.hasLiveSnapshot,
    pending: !simulatorReady,
    error: catalogError ? 'Scenarios unavailable: ' + catalogError : null,
    mode: viewMode,
    hasSavedRun: Boolean(savedReplay || archive.list.runs?.length),
    onModeChange: handleMode,
    onLaunch: handleStart,
    onStop: handleStop,
    onRestart: handleRestart,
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
    replayLoad.current = { version, runId: detail.id, intent: 'archive' }
    setReplayRequest({ status: 'loading', runId: detail.id })
    const current = () =>
      Boolean(archiveDialog.current?.open) &&
      replayLoad.current.version === version &&
      archive.isSelected(detail.id)
    try {
      const frames = await api.getFrames(detail.id)
      if (!current()) return
      const saved = makeReplaySource(detail, frames)
      setSelection(null)
      replay.load(saved)
      store.setViewMode('replay')
      setReplayRequest(null)
      if (archiveDialog.current?.open) archiveDialog.current.close()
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
      if (replayLoad.current.version === version) {
        replayLoad.current = { version, runId: null, intent: null }
      }
    }
  }

  const deleteArchiveRun = async (runId: string) => {
    if (replayLoad.current.runId === runId) cancelReplayLoad()
    try {
      await archive.remove(runId)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'run_not_found') {
        if (replay.getSnapshot().source?.runId === runId) {
          setSelection(null)
          replay.clear()
          store.setViewMode('live')
        }
      }
      throw error
    }
    if (replay.getSnapshot().source?.runId === runId) {
      setSelection(null)
      replay.clear()
      store.setViewMode('live')
    }
  }

  const replayView = useMemo(
    () => (viewMode === 'replay' ? selectReplayDisplay(replayState, world) : null),
    [replayState, viewMode, world],
  )
  const source = replayView ?? selectLiveDisplay(snapshot, world)
  const selectEvent = (candidate: MissionEvent) => {
    const active = replay.getSnapshot().source
    if (store.getRaw().viewMode !== 'replay' || !active || candidate.runId !== active.runId) return
    const event = active.detail.events.find((item) => item.eventSeq === candidate.eventSeq)
    if (!event || !Number.isFinite(event.t) || event.t < 0 || event.t > active.durationS) return
    replay.seekEvent(event.t)
    // Events carry a timestamp, not a location. Use a recorded sample, never an interpolated pose.
    const frame = active.frames[indexAtOrBefore(active.frames, event.t)]
    setSelection({
      source: active,
      event,
      seekVersion: replay.getSnapshot().seekVersion,
      frame:
        frame?.runId === active.runId &&
        Number.isFinite(frame.pose?.x) &&
        Number.isFinite(frame.pose?.y)
          ? frame
          : null,
      located: false,
    })
  }
  const location = selected ? (
    <EventLocation
      event={selected.event}
      frame={selected.frame}
      located={selected.located}
      showMessage
      onLocate={() => {
        if (
          !selected.frame ||
          !isCurrentEvent(selected, replay.getSnapshot(), store.getRaw().viewMode)
        )
          return
        setSelection({ ...selected, located: true })
        arenaRegion.current?.focus()
      }}
    />
  ) : null
  const { run: displayRun, frame: displayFrame, speed } = source
  const [sourceLabel, sourceHint] = !simulatorReady
    ? ['Arena preview', 'Waiting for the simulator.']
    : replayView
      ? ['Saved replay', 'Scrub the recorded route.']
      : live.finished
        ? ['Finished live run', 'Review the final readings.']
        : live.activeRun
          ? connection === 'online' && !stale && snapshot.hasLiveSnapshot
            ? ['Live simulation', 'Following the rover.']
            : ['Last live data', 'Waiting for fresh telemetry.']
          : ['Arena preview', 'Choose a scenario to begin.']
  const delayed = stale && connection === 'online' && snapshot.hasLiveSnapshot
  const visibleConnection =
    hosted?.notice && hosted.notice.status !== 'connecting' ? 'offline' : connection
  const LinkIcon = delayed ? Clock3 : CONNECTION_ICONS[visibleConnection]
  const linkStatus = CONNECTION_LABELS[visibleConnection] + (delayed ? ' · Stale' : '')
  const connectionCaption = delayed
    ? 'Stale'
    : visibleConnection === 'online'
      ? 'Live'
      : CONNECTION_LABELS[visibleConnection]
  const finished = viewMode === 'live' ? live.finished : null
  const finishedEvents = finished
    ? finished.summary.eventCounts.info +
      finished.summary.eventCounts.warning +
      finished.summary.eventCounts.critical
    : 0

  const finishedSummary = finished && (
    <section className="rail-summary" aria-label="Final run summary">
      <h3>Run {finished.run.status}</h3>
      <dl className="rail-readings">
        <div>
          <dt>Duration</dt>
          <dd>{finished.summary.durationS.toFixed(2)} s</dd>
        </div>
        <div>
          <dt>Distance</dt>
          <dd>{finished.summary.distanceM.toFixed(2)} m</dd>
        </div>
        <div>
          <dt>Max position error</dt>
          <dd>{finished.summary.maxPositionErrorM.toFixed(3)} m</dd>
        </div>
        <div>
          <dt>Events</dt>
          <dd>{finishedEvents}</dd>
        </div>
      </dl>
    </section>
  )

  const archiveContent = (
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
      onDownload={hosted?.connection?.downloadRun}
      onDeleteRun={deleteArchiveRun}
    />
  )

  return (
    <div className="app-shell studio-shell" data-fitted={fitted || undefined}>
      <a className="skip-link" href="#mission-control">
        Skip to mission control
      </a>
      <header className="top-bar workspace-header studio-header">
        <div className="brand">
          <WayfarerMark size={28} className="workspace-mark" />
          <div>
            <h1>Wayfarer Twin</h1>
            <p className="brand-subtitle">Rover simulation studio</p>
          </div>
        </div>
        <nav className="navigation" aria-label="Workspace">
          <a href="#mission-control" aria-current={archiveOpen ? undefined : 'location'}>
            <Box aria-hidden="true" size={16} /> Mission Control
          </a>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-controls="saved-runs"
            aria-expanded={archiveOpen}
            disabled={!simulatorReady}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              showArchive()
            }}
          >
            <Archive aria-hidden="true" size={16} /> Run Archive
          </button>
        </nav>
        <div className="top-status">
          <HintTooltip text={'Simulation connection: ' + linkStatus}>
            <span
              className={'connection-pill connection-' + (delayed ? 'stale' : visibleConnection)}
              role="status"
              aria-label="Simulation connection"
            >
              <LinkIcon aria-hidden="true" size={16} />
              <span className="connection-state">{connectionCaption}</span>
            </span>
          </HintTooltip>
        </div>
        <div className="actions top-actions">
          <WorkspaceAppearance />
        </div>
      </header>

      <main
        id="mission-control"
        className="studio-layout"
        tabIndex={-1}
        aria-label="Mission Control workspace"
      >
        <section
          ref={arenaRegion}
          tabIndex={-1}
          className="studio-stage stage-panel"
          aria-labelledby="arena-title"
          aria-describedby="arena-source"
        >
          <header className="studio-stage-top">
            <div className="studio-arena-identity">
              <h2 id="arena-title">Rover Arena</h2>
              <p className="studio-arena-source" id="arena-source">
                <span>{sourceLabel}</span> · {sourceHint}
              </p>
            </div>
            {viewMode === 'live' && <MissionSetup control={control} />}
          </header>
          <div className="studio-viewport">
            <Viewport
              store={store}
              world={world}
              replayView={replayView}
              locatedFrame={selected?.located ? selected.frame : null}
              overlayActions={(fitButton) => (
                <MissionActions
                  control={control}
                  replayControls={{ store: replay, state: replayState }}
                  canvasReplayNotice={canvasReplayNotice}
                  canReplay={simulatorReady}
                  fitButton={fitButton}
                />
              )}
            />
            {fitted && selected ? <div className="studio-timeline-location">{location}</div> : null}
          </div>
          <div className="studio-stage-footer">
            <dl className="studio-stage-context run-context" aria-label="Displayed run">
              <div>
                <dt>Scenario</dt>
                <dd>{displayRun?.scenarioName ?? 'No run selected'}</dd>
              </div>
              {displayRun && speed !== null ? (
                <div>
                  <dt>{replayView ? 'Playback speed' : 'Run speed'}</dt>
                  <dd>{speed}×</dd>
                </div>
              ) : null}
              {displayRun ? (
                <div className="context-id">
                  <dt>Run ID</dt>
                  <dd>{displayRun.id}</dd>
                </div>
              ) : null}
            </dl>
            {fitted && finishedSummary}
          </div>
          {viewMode === 'replay' ? (
            <PlaybackBar
              replay={replay}
              state={replayState}
              selectedEventSeq={selected?.event.eventSeq}
              onSelectEvent={selectEvent}
            />
          ) : null}
          {!fitted && selected ? location : null}
        </section>
        <aside className="studio-mission" aria-label="Mission tools">
          <section
            id="studio-setup"
            tabIndex={-1}
            className="studio-section studio-setup"
            data-testid="mission-controls"
            aria-labelledby="inspector-title"
          >
            <div className="panel-heading">
              <div>
                {!fitted && <p className="eyebrow">Mission setup</p>}
                <h2 id="inspector-title">Mission Control</h2>
              </div>
            </div>
            <div className="panel-body">
              <MissionControls control={control} compact={fitted} />
              {hosted?.notice && (
                <div className="hosted-session-notice">
                  <p role={hosted.notice.status === 'error' ? 'alert' : 'status'}>
                    {hosted.notice.message}
                  </p>
                  {hosted.retry && (
                    <button className="arena-button" type="button" onClick={hosted.retry}>
                      Try again
                    </button>
                  )}
                </div>
              )}
              {catalogError ? (
                <button className="button button-secondary" type="button" onClick={retryCatalog}>
                  Try again
                </button>
              ) : null}
              {viewMode === 'live' && delayed ? (
                <p className="warning">
                  {displayFrame
                    ? 'Live data is delayed. Showing the last received frame.'
                    : 'Live data is delayed. No frame received yet.'}
                </p>
              ) : null}
            </div>
          </section>
          <section
            className="studio-section studio-instruments"
            aria-labelledby="rover-instruments-title"
            data-testid="sidebar-sensors"
          >
            <div className="panel-heading">
              <h2 id="rover-instruments-title">Rover instruments</h2>
            </div>
            <div className="panel-body">
              {viewMode === 'live' && live.activeRun && !displayFrame && (
                <p className="rail-note" role="status">
                  Waiting for the first telemetry frame.
                </p>
              )}
              <TelemetryHud frame={displayFrame} world={source.world} />
              {!fitted && finishedSummary}
            </div>
          </section>
          <ScenarioLibraryFooter control={control} />
        </aside>
        <aside className="studio-signals" aria-label="Run inspector">
          <section
            className="studio-section studio-chart-section chart-slot"
            data-testid="mission-charts"
            aria-labelledby="chart-title"
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Signals</p>
                <h2 id="chart-title">Telemetry timeline</h2>
              </div>
            </div>
            <ChartPane
              store={store}
              world={world}
              replayView={replayView}
              onSeek={replayView?.run ? replay.seek : undefined}
              compact={fitted}
            />
          </section>
        </aside>
      </main>
      <StudioDialog
        dialogRef={archiveDialog}
        id="saved-runs"
        title="Saved runs"
        onClose={() => {
          if (archiveDialog.current?.open) return
          setArchiveOpen(false)
          cancelReplayLoad()
        }}
      >
        {archiveContent}
      </StudioDialog>
    </div>
  )
}
