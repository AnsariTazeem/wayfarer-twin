import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import App from './App'
import {
  makeEvent,
  makeFrame,
  makeFramesResponse,
  makeRunDetail,
  makeRunListItem,
  makeRunMeta,
  makeScenario,
  makeSummary,
  makeWorld,
  TEST_RUN_ID,
} from './test/fixtures'
import type { Event as MissionEvent, RunListItem, TelemetryFrame } from './types/generated'

class FakeWebSocket {
  static instances: FakeWebSocket[] = []

  readonly url: string
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  closed = false

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  open(): void {
    this.onopen?.(new Event('open'))
  }

  emit(message: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }))
  }

  close(): void {
    this.closed = true
    this.onclose?.(new CloseEvent('close'))
  }

  send(): void {
    /* outbound messages are not used by the server-to-client protocol */
  }
}

interface MockServer {
  runs: RunListItem[]
  frames: TelemetryFrame[]
  framesByRun?: Record<string, TelemetryFrame[]>
  events?: MissionEvent[]
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

let server: MockServer
let fetchMock: Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>

const RUN_DETAIL = '/api/runs/' + TEST_RUN_ID

function fetchCall(path: string, method = 'GET'): RequestInit | undefined {
  const calls = fetchMock.mock.calls as [string, RequestInit | undefined][]
  const match = calls.find(([url, init]) => url === path && (init?.method ?? 'GET') === method)
  return match?.[1]
}

function renderStudio() {
  render(<App />)
  // Reproduce native dialog focus/close lifecycle in jsdom; browsers handle it directly.
  const dialog = document.querySelector<HTMLDialogElement>('#saved-runs')!
  let opener: HTMLElement | null
  dialog.showModal = () => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.setAttribute('open', '')
    dialog.querySelector('button')?.focus()
  }
  dialog.close = () => {
    dialog.removeAttribute('open')
    opener?.focus()
    dialog.dispatchEvent(new Event('close'))
  }
  return dialog
}

function openRunArchive() {
  fireEvent.click(screen.getByRole('button', { name: 'Run Archive' }))
  return within(screen.getByRole('dialog', { name: 'Saved runs' }))
}

describe('App', () => {
  beforeEach(() => {
    server = {
      runs: [],
      frames: [makeFrame(0), makeFrame(1), makeFrame(2)],
    }
    FakeWebSocket.instances = []
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      if (path === '/api/scenarios' && method === 'GET') {
        return jsonResponse([
          makeScenario(),
          makeScenario({
            id: 'wheel-slip',
            name: 'Wet Floor — Wheel Slip',
            difficulty: 'Challenging',
          }),
        ])
      }
      if (path === '/api/world' && method === 'GET') return jsonResponse(makeWorld())
      if (path === '/api/runs' && method === 'GET') return jsonResponse(server.runs)
      const saved = server.runs.find((run) => path === '/api/runs/' + run.id)
      if (saved && method === 'GET') {
        return jsonResponse(
          makeRunDetail({
            ...saved,
            events: (server.events ?? makeRunDetail().events).map((event) => ({
              ...event,
              runId: saved.id,
            })),
          }),
        )
      }
      if (saved && method === 'DELETE') {
        server.runs = server.runs.filter((run) => run.id !== saved.id)
        return new Response(null, { status: 204 })
      }
      const archivedFrames = server.runs.find((run) => path === `/api/runs/${run.id}/frames`)
      if (archivedFrames && method === 'GET' && server.framesByRun?.[archivedFrames.id]) {
        return jsonResponse({
          runId: archivedFrames.id,
          frames: server.framesByRun[archivedFrames.id],
        })
      }
      if (path === `/api/runs/${TEST_RUN_ID}/frames` && method === 'GET') {
        return jsonResponse(makeFramesResponse(server.frames))
      }
      if (path === '/api/sim/start' && method === 'POST') {
        return jsonResponse({ run: makeRunMeta() })
      }
      if (path === '/api/sim/speed' && method === 'POST') {
        return jsonResponse({ speed: JSON.parse(String(init?.body)).speed })
      }
      if (path === '/api/sim/restart' && method === 'POST') {
        return jsonResponse({ run: makeRunMeta({ id: 'nominal-patrol-bc6543' }) })
      }
      if (path === '/api/sim/stop' && method === 'POST') {
        return jsonResponse({ ok: true, runId: TEST_RUN_ID })
      }
      return jsonResponse(
        { error: { code: 'run_not_found', message: `No route for ${method} ${path}` } },
        404,
      )
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('restarts the active run in the arena instead of opening a recording', async () => {
    renderStudio()
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const socket = FakeWebSocket.instances[0]
    const run = makeRunMeta()
    act(() => {
      socket.open()
      socket.emit({ type: 'run_started', run })
      socket.emit({ type: 'frame', runId: run.id, frame: makeFrame(1) })
    })
    const button = screen.getByRole('button', { name: 'Replay' })
    expect(button).toHaveAttribute('title', 'Restart this live run from the beginning')
    expect(button).toBeEnabled()
    const recentList = fetchMock.mock.calls.filter(([url]) => url === '/api/runs').length
    fireEvent.click(button)
    expect(screen.getByRole('button', { name: 'Restarting…' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Restarting…' }))
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/sim/restart')).toHaveLength(1)
    expect(JSON.parse(String(fetchCall('/api/sim/restart', 'POST')?.body))).toEqual({
      runId: run.id,
    })
    await screen.findByRole('button', { name: 'Replay' })
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/runs')).toHaveLength(recentList)

    const replacement = makeRunMeta({ id: 'nominal-patrol-bc6543' })
    act(() => {
      socket.emit({
        type: 'run_finished',
        run: { ...run, status: 'aborted' },
        summary: makeSummary({ status: 'aborted' }),
      })
      socket.emit({ type: 'run_started', run: replacement })
      socket.emit({
        type: 'frame',
        runId: replacement.id,
        frame: makeFrame(0, { runId: replacement.id }),
      })
    })
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Saved runs' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Replay' })).toHaveAttribute(
      'title',
      'Restart this live run from the beginning',
    )
  })

  it('keeps the visible live run if the restart request is stale or rejected', async () => {
    const normalFetch = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((input, init) =>
      input === '/api/sim/restart'
        ? Promise.resolve(
            jsonResponse(
              { error: { code: 'no_active_run', message: 'That run is no longer active' } },
              409,
            ),
          )
        : normalFetch(input, init),
    )
    renderStudio()
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const socket = FakeWebSocket.instances[0]
    const run = makeRunMeta()
    act(() => {
      socket.open()
      socket.emit({ type: 'run_started', run })
      socket.emit({ type: 'frame', runId: run.id, frame: makeFrame(40) })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That run is no longer active')
    expect(screen.getByTestId('arena-time')).toHaveTextContent('2.00 s')
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
  })

  it('renders the shell, loads scenarios and connects the live socket', async () => {
    renderStudio()

    expect(screen.getByRole('heading', { name: 'Wayfarer Twin' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Mission Control' })).toBeInTheDocument()
    const tools = within(screen.getByRole('complementary', { name: 'Mission tools' }))
    expect(tools.queryByRole('button', { name: 'Start run' })).not.toBeInTheDocument()
    expect(tools.queryByRole('group', { name: 'View mode' })).not.toBeInTheDocument()
    expect(tools.queryByRole('region', { name: 'Event feed' })).not.toBeInTheDocument()
    const library = tools.getByRole('button', { name: 'Scenario library' })
    expect(library).toHaveAttribute('aria-haspopup', 'dialog')
    expect(library.closest('footer')).toBe(screen.getByTestId('sidebar-sensors').nextElementSibling)
    const signals = within(screen.getByRole('complementary', { name: 'Run inspector' }))
    expect(signals.getByRole('region', { name: 'Telemetry timeline' })).toBeInTheDocument()
    const arena = within(screen.getByRole('region', { name: 'Rover Arena' }))
    const actions = arena.getByRole('group', { name: 'Arena run controls' })
    expect(within(actions).getByRole('button', { name: 'Start run' })).toBeDisabled()
    expect(within(actions).getByRole('button', { name: 'Replay' })).toBeInTheDocument()
    expect(arena.getByRole('heading', { name: 'Rover Arena' })).toBeInTheDocument()
    const setup = within(arena.getByRole('group', { name: 'Run setup' }))
    expect(setup.getByRole('combobox', { name: 'Scenario' })).toBeInTheDocument()
    expect(setup.getByRole('combobox', { name: 'Next run speed' })).toBeInTheDocument()
    expect(tools.queryByRole('combobox', { name: 'Scenario' })).not.toBeInTheDocument()
    expect(tools.getByRole('region', { name: 'Rover instruments' })).toBeInTheDocument()
    const metrics = within(arena.getByLabelText('Arena readings'))
    expect(metrics.getAllByText('—')).toHaveLength(3)
    const navigation = within(screen.getByRole('navigation', { name: 'Workspace' }))
    const missionLink = navigation.getByRole('link', { name: 'Mission Control' })
    const archiveButton = navigation.getByRole('button', { name: 'Run Archive' })
    expect(missionLink).toHaveAttribute('href', '#mission-control')
    expect(missionLink).toHaveAttribute('aria-current', 'location')
    expect(archiveButton).toHaveAttribute('aria-haspopup', 'dialog')
    expect(archiveButton).toHaveAttribute('aria-controls', 'saved-runs')
    expect(archiveButton).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('dialog', { name: 'Saved runs' })).not.toBeInTheDocument()
    const link = screen.getByRole('status', { name: 'Simulation connection' })
    expect(link).toHaveTextContent('Connecting')
    expect(screen.getByRole('region', { name: 'Rover Arena' })).toHaveAccessibleDescription(
      'Arena preview · Choose a scenario to begin.',
    )
    expect(screen.getByLabelText('Simulator status')).toHaveTextContent('Awaiting simulator')
    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument()

    const picker = screen.getByRole('combobox', { name: 'Scenario' })
    await waitFor(() => expect(picker).toHaveTextContent('Nominal Patrol'))
    fireEvent.click(picker)
    const choices = within(screen.getByRole('listbox', { name: 'Scenario' }))
    expect(choices.getByRole('option', { name: 'Nominal Patrol' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(choices.getByRole('option', { name: 'Wet Floor — Wheel Slip' })).toBeInTheDocument()
    fireEvent.keyDown(picker, { key: 'Escape' })
    const viewportFallback = await screen.findByText(/3D preview unavailable/)
    expect(viewportFallback.closest('.viewport-screen')).toContainElement(actions)
    expect(screen.getAllByRole('group', { name: 'Arena run controls' })).toHaveLength(1)

    const socket = FakeWebSocket.instances[0]
    expect(socket.url).toMatch(/\/ws\/live$/)
    act(() => socket.open())
    expect(link).toHaveTextContent(/^Live$/)
    expect(screen.getByLabelText('Simulator status')).toHaveTextContent('Awaiting simulator')
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled()
    act(() => socket.close())
    expect(link).toHaveTextContent('Reconnecting')
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(link).toHaveTextContent('Offline')
  })

  it('keeps one arena while fitted details open and replay returns focus to it', async () => {
    server.runs = [makeRunListItem()]
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width: 68rem'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    renderStudio()
    const stage = screen.getByRole('region', { name: 'Rover Arena' })
    const missionLink = screen.getByRole('link', { name: 'Mission Control' })
    const archiveButton = screen.getByRole('button', { name: 'Run Archive' })
    const arena = screen.getByTestId('twin-stage')
    expect(screen.getByRole('region', { name: 'Rover instruments' })).toBeVisible()
    const archive = openRunArchive()
    expect(archiveButton).toHaveAttribute('aria-expanded', 'true')
    expect(missionLink).not.toHaveAttribute('aria-current')
    fireEvent.click(await archive.findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await archive.findByRole('button', { name: 'Open replay' }))
    await screen.findByLabelText('Replay timeline')
    expect(screen.queryByRole('dialog', { name: 'Saved runs' })).not.toBeInTheDocument()
    expect(archiveButton).toHaveAttribute('aria-expanded', 'false')
    expect(missionLink).toHaveAttribute('aria-current', 'location')
    expect(stage).toHaveFocus()
    expect(screen.getByTestId('twin-stage')).toBe(arena)

    const inspector = within(screen.getByRole('complementary', { name: 'Run inspector' }))
    for (const title of ['Tracking Error', 'Velocity', 'Power & Thermal']) {
      expect(inspector.getByRole('figure', { name: title })).toBeVisible()
    }
    expect(inspector.queryByRole('combobox', { name: 'Signal' })).not.toBeInTheDocument()
    const metrics = within(stage).getByLabelText('Arena readings')
    expect(metrics).toHaveAttribute('data-frame-seq', '0')
    const rail = within(screen.getByRole('region', { name: 'Rover instruments' }))
    expect(rail.getByRole('table', { name: 'Pose comparison' })).toBeVisible()
    expect(rail.getByRole('region', { name: 'Battery and thermal' })).toBeVisible()
    expect(rail.getByLabelText('Rover telemetry')).toHaveAttribute('data-frame-seq', '0')
    expect(rail.getByRole('region', { name: 'Heading and route' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'All instruments' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Event feed/ })).not.toBeInTheDocument()
  })

  it('keeps the workspace in place while the archive opens and restores nav on close', async () => {
    const dialog = renderStudio()
    const viewport = screen.getByTestId('twin-stage')
    const missionLink = screen.getByRole('link', { name: 'Mission Control' })
    const archiveButton = screen.getByRole('button', { name: 'Run Archive' })
    const url = window.location.href
    fireEvent.click(archiveButton)
    expect(archiveButton).toHaveAttribute('aria-expanded', 'true')
    expect(missionLink).not.toHaveAttribute('aria-current')
    expect(dialog).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(archiveButton).toHaveFocus()
    expect(archiveButton).toHaveAttribute('aria-expanded', 'false')
    expect(missionLink).toHaveAttribute('aria-current', 'location')
    expect(window.location.href).toBe(url)
    expect(screen.getByTestId('twin-stage')).toBe(viewport)
    // Model a browser-initiated close (e.g. the default action for Escape).
    fireEvent.click(archiveButton)
    act(() => dialog.close())
    expect(archiveButton).toHaveFocus()
    expect(missionLink).toHaveAttribute('aria-current', 'location')
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Scenario' })).toHaveTextContent(
        'Nominal Patrol',
      ),
    )
  })

  it('streams a live run over the socket and refreshes the saved runs list', async () => {
    renderStudio()
    const picker = screen.getByRole('combobox', { name: 'Scenario' })
    await waitFor(() => expect(picker).toHaveTextContent('Nominal Patrol'))
    const socket = FakeWebSocket.instances[0]

    act(() => {
      socket.open()
      socket.emit({
        type: 'hello',
        activeRun: null,
        snapshotFrame: null,
        events: [],
        simSpeed: 1.0,
        simStatus: {
          running: false,
          runId: null,
          scenarioId: null,
          simTimeS: null,
          speed: 1.0,
        },
      })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start run' }))
    await waitFor(() => {
      const startCall = fetchCall('/api/sim/start', 'POST')
      expect(startCall).toBeTruthy()
      expect(JSON.parse(String(startCall?.body))).toEqual({ scenarioId: 'nominal-patrol' })
    })

    const activeRun = makeRunMeta()
    act(() => {
      socket.emit({ type: 'run_started', run: activeRun })
    })
    expect(
      within(screen.getByRole('group', { name: 'Arena run controls' })).getByRole('button', {
        name: 'Stop',
      }),
    ).toBeEnabled()

    const frame = makeFrame(5, { t: 0.25 })
    act(() => {
      socket.emit({
        type: 'event',
        runId: TEST_RUN_ID,
        event: makeEvent({
          eventSeq: 1,
          type: 'RUN_COMPLETED',
          t: 0.25,
          message: 'Mission complete in 0.25 s',
          data: { durationS: 0.25, waypointsReached: 0 },
        }),
      })
      socket.emit({ type: 'frame', runId: TEST_RUN_ID, frame })
    })
    expect(screen.getByTestId('arena-time')).toHaveTextContent('0.25 s')
    expect(screen.getByRole('columnheader', { name: 'Observed' })).toBeVisible()
    expect(screen.getByLabelText('Rover telemetry')).toHaveAttribute(
      'data-frame-seq',
      String(frame.seq),
    )
    expect(screen.queryByText(/Mission complete in 0\.25 s/)).not.toBeInTheDocument()

    server.runs = [makeRunListItem()]
    act(() => {
      socket.emit({
        type: 'run_finished',
        run: makeRunMeta({
          status: 'completed',
          endedAt: '2026-12-17T10:00:02.250Z',
          durationS: 0.25,
        }),
        summary: makeSummary({ durationS: 0.25 }),
      })
    })
    expect(screen.getByText('Run completed')).toBeInTheDocument()
    expect(
      await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }),
    ).toBeInTheDocument()
  })

  it('shows unavailable catalog state, supports retry, and preserves accessible landmarks', async () => {
    const normalFetch = fetchMock.getMockImplementation()!
    let failCatalog = true
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (input === '/api/scenarios' && failCatalog) {
        failCatalog = false
        return Promise.resolve(
          jsonResponse({ error: { code: 'internal_error', message: 'Try again later' } }, 500),
        )
      }
      return normalFetch(input, init)
    })
    renderStudio()
    expect(screen.getByRole('link', { name: 'Skip to mission control' })).toHaveAttribute(
      'href',
      '#mission-control',
    )
    expect(screen.getByRole('main', { name: 'Mission Control workspace' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Scenarios unavailable: Try again later',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    const picker = screen.getByRole('combobox', { name: 'Scenario' })
    await waitFor(() => expect(picker).toHaveTextContent('Nominal Patrol'))
  })

  it('opens details without frames and starts replay only on an explicit action', async () => {
    server.runs = [makeRunListItem()]
    renderStudio()
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()

    const archive = openRunArchive()
    expect(archive.getByRole('button', { name: 'Close' })).toHaveFocus()
    fireEvent.click(await archive.findByRole('button', { name: /Nominal Patrol/ }))

    const open = await screen.findByRole('button', { name: 'Open replay' })
    expect(screen.getByRole('list', { name: 'Recorded events' })).toHaveTextContent(
      'Mission complete',
    )
    expect(fetchCall(RUN_DETAIL)).toBeTruthy()
    expect(fetchCall(RUN_DETAIL + '/frames')).toBeUndefined()
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
    fireEvent.click(open)
    const playback = within(await screen.findByTestId('playback-bar'))
    const stage = screen.getByRole('region', { name: 'Rover Arena' })
    expect(stage).toHaveFocus()
    expect(fetchCall(RUN_DETAIL + '/frames')).toBeTruthy()
    act(() => FakeWebSocket.instances[0].close())
    expect(screen.getByText('Reconnecting')).toBeInTheDocument()
    expect(within(stage).getByText('Saved replay')).toBeInTheDocument()
    expect(within(stage).queryByRole('group', { name: 'Run setup' })).not.toBeInTheDocument()
    const arenaActions = within(within(stage).getByRole('group', { name: 'Arena run controls' }))
    expect(arenaActions.getByRole('button', { name: 'Pause' })).toBeEnabled()
    expect(playback.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument()
    fireEvent.click(playback.getByRole('button', { name: /Event list/ }))
    const events = within(playback.getByLabelText('Replay timeline event list'))
    fireEvent.click(events.getByRole('button', { name: /Seek to Run started/u }))
    expect(screen.getByTestId('arena-time')).toHaveTextContent('0.00 s')
    expect(arenaActions.getByRole('button', { name: 'Play' })).toBeEnabled()
    fireEvent.click(playback.getByRole('button', { name: 'Next frame' }))
    expect(screen.getByTestId('arena-time')).toHaveTextContent('0.05 s')
    const theme = screen.getByRole('button', { name: 'Switch to light theme' })
    fireEvent.click(theme)
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    expect(screen.getByTestId('arena-time')).toHaveTextContent('0.05 s')
    expect(arenaActions.getByRole('button', { name: 'Play' })).toBeEnabled()
    fireEvent.click(theme)
    const rate = playback.getByRole('combobox', { name: 'Playback speed' })
    fireEvent.click(rate)
    fireEvent.click(
      within(playback.getByRole('listbox', { name: 'Playback speed' })).getByRole('option', {
        name: '4x',
      }),
    )
    expect(rate).toHaveTextContent('4x')
    fireEvent.keyDown(document, { key: 'End' })
    expect(screen.getByTestId('arena-time')).toHaveTextContent('1.00 s')
    fireEvent.keyDown(document, { key: 'Home' })
    expect(playback.getByTestId('playhead-time')).toHaveTextContent('0.00 s / 1.00 s')
  })
  it('locates a selected timeline event at the last recorded pose, not an interpolated point', async () => {
    server.runs = [makeRunListItem()]
    server.events = [makeEvent({ eventSeq: 4, t: 0.075, message: 'Wheel slip' })]
    server.frames = [
      makeFrame(1, { pose: { x: 2, y: -3, theta: 0 } }),
      makeFrame(2, { pose: { x: 8, y: 6, theta: 0 } }),
    ]
    renderStudio()
    fireEvent.click(await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open replay' }))
    const timeline = within(await screen.findByRole('group', { name: 'Timeline events' }))
    const mark = timeline.getByRole('button', { name: /Seek to Wheel slip/ })
    fireEvent.click(mark)
    expect(mark).toHaveAttribute('aria-current', 'true')
    const location = within(screen.getByRole('group', { name: 'Selected event location' }))
    expect(location.getByText(/Recorded rover pose at T\+0\.05 s/)).toHaveTextContent(
      'X 2.00 m, Y -3.00 m',
    )
    expect(screen.queryByText('Located rover pose')).not.toBeInTheDocument()
    const locate = location.getByRole('button', { name: 'Locate' })
    locate.focus()
    expect(locate).toHaveFocus()
    fireEvent.click(locate)
    expect(screen.getByRole('region', { name: 'Rover Arena' })).toHaveFocus()
    expect(screen.getByText('Located rover pose')).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Replay timeline' })).toHaveValue('0.075')
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: /Event list/ }))
    const eventList = within(screen.getByLabelText('Replay timeline event list'))
    const listEvent = eventList.getByRole('button', { name: /Seek to Wheel slip/ })
    expect(listEvent).toHaveAttribute('aria-current', 'true')
    fireEvent.click(listEvent)
    expect(location.getByRole('button', { name: 'Locate' })).toBeEnabled()
    expect(screen.getAllByRole('group', { name: 'Selected event location' })).toHaveLength(1)
    expect(screen.queryByText('Located rover pose')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Next frame' }))
    expect(screen.queryByRole('group', { name: 'Selected event location' })).not.toBeInTheDocument()
    expect(mark).not.toHaveAttribute('aria-current')
  })

  it('does not borrow a later pose for an event before the first recorded frame', async () => {
    server.runs = [makeRunListItem()]
    server.frames = [makeFrame(1)]
    renderStudio()
    fireEvent.click(await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open replay' }))
    fireEvent.click(await screen.findByRole('button', { name: /Event list/ }))
    const events = within(screen.getByLabelText('Replay timeline event list'))
    fireEvent.click(events.getByRole('button', { name: /Seek to Run started/ }))
    const location = within(screen.getByRole('group', { name: 'Selected event location' }))
    expect(location.getByText(/No recorded rover pose at or before this event/)).toBeInTheDocument()
    expect(location.getByRole('button', { name: 'Locate' })).toBeDisabled()
    expect(screen.queryByText('Located rover pose')).not.toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Replay timeline' })).toHaveValue('0')
  })

  it('uses one exact archived frame for the charts and canonical replay clock', async () => {
    server.runs = [makeRunListItem()]
    server.frames.push(makeFrame(3))
    renderStudio()
    fireEvent.click(await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open replay' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    fireEvent.keyDown(document, { key: 'End' })
    const charts = within(screen.getByTestId('mission-charts'))
    const scopeReadings = () => charts.getAllByLabelText('Values at current time')
    await waitFor(() => {
      expect(scopeReadings().map((item) => item.getAttribute('data-frame-seq'))).toEqual([
        '3',
        '3',
        '3',
      ])
    })
    const plot = charts.getByRole('group', { name: /Velocity plot, arrow keys/ })
    vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 300,
      bottom: 146,
      width: 300,
      height: 146,
      toJSON: () => ({}),
    })
    const x = 43 + (300 - 86) * 0.53
    fireEvent.pointerDown(plot, { pointerId: 1, clientX: x, button: 0 })
    fireEvent.pointerUp(plot, { pointerId: 1, clientX: x, button: 0 })
    expect(screen.getByTestId('arena-time')).toHaveTextContent('0.08 s')
    expect(scopeReadings().map((item) => item.getAttribute('data-frame-seq'))).toEqual([
      '1',
      '1',
      '1',
    ])
    expect(scopeReadings().map((item) => item.getAttribute('data-run-id'))).toEqual([
      TEST_RUN_ID,
      TEST_RUN_ID,
      TEST_RUN_ID,
    ])

    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    fireEvent.keyDown(plot, { key: 'Enter' })
    expect(scopeReadings().map((item) => item.getAttribute('data-frame-seq'))).toEqual([
      '2',
      '2',
      '2',
    ])
  })

  it('keeps a saved source selected while a different live run starts, then restores live on switch', async () => {
    server.runs = [makeRunListItem()]
    renderStudio()
    fireEvent.click(await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open replay' }))
    const displayed = screen.getByLabelText('Displayed run')
    expect(await screen.findByText('Saved replay')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Event list/ }))
    const events = within(screen.getByLabelText('Replay timeline event list'))
    fireEvent.click(events.getByRole('button', { name: /Seek to Run started/ }))
    const location = within(screen.getByRole('group', { name: 'Selected event location' }))
    fireEvent.click(location.getByRole('button', { name: 'Locate' }))

    const next = makeRunMeta({ id: 'subsequent-run', scenarioName: 'New live scenario', speed: 2 })
    const socket = FakeWebSocket.instances[0]
    act(() => {
      socket.open()
      socket.emit({ type: 'run_started', run: next })
      socket.emit({
        type: 'event',
        runId: next.id,
        event: makeEvent({ runId: next.id, message: 'Live-only event' }),
      })
      socket.emit({ type: 'frame', runId: next.id, frame: makeFrame(140, { runId: next.id }) })
    })
    expect(screen.getByText('Saved replay')).toBeInTheDocument()
    expect(screen.getByText('Located rover pose')).toBeInTheDocument()
    expect(screen.queryByText('Live-only event')).not.toBeInTheDocument()
    expect(screen.getByTestId('arena-time')).not.toHaveTextContent('7.00 s')
    const chartScope = within(screen.getByTestId('mission-charts'))
    const chartRunIds = () =>
      chartScope
        .getAllByLabelText('Values at current time')
        .map((panel) => panel.getAttribute('data-run-id'))
    expect(chartRunIds()).toEqual([TEST_RUN_ID, TEST_RUN_ID, TEST_RUN_ID])
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    fireEvent.click(
      within(screen.getByRole('group', { name: 'View mode' })).getByRole('button', {
        name: 'Back to arena',
      }),
    )
    expect(within(displayed).getByText('New live scenario')).toBeInTheDocument()
    expect(screen.queryByText('Located rover pose')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()
    expect(within(displayed).getByText(next.id)).toBeInTheDocument()
    expect(screen.getByTestId('arena-time')).toHaveTextContent('7.00 s')
    expect(chartRunIds()).toEqual([next.id, next.id, next.id])
    expect(screen.getByRole('combobox', { name: 'Scenario' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Scenario' })).toHaveValue(next.scenarioId)
    expect(screen.getByLabelText('Live speed')).toHaveValue('2')
    fireEvent.click(screen.getByLabelText('Live speed'))
    fireEvent.click(screen.getByRole('option', { name: '4\u00d7' }))
    await waitFor(() => expect(within(displayed).getByText('4\u00d7')).toBeInTheDocument())
    expect(JSON.parse(String(fetchCall('/api/sim/speed', 'POST')?.body))).toEqual({ speed: 4 })
    const reopened = openRunArchive()
    fireEvent.click(await reopened.findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await reopened.findByRole('button', { name: 'Open replay' }))
    expect(await screen.findByText('Saved replay')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Selected event location' })).not.toBeInTheDocument()
    expect(screen.queryByText('Located rover pose')).not.toBeInTheDocument()
  })

  it('replays the fresh newest archive row rather than the previously selected recording', async () => {
    const older = makeRunListItem()
    const newer = makeRunListItem({
      id: 'dock-newest',
      scenarioId: 'dock',
      scenarioName: 'Dock run',
      startedAt: '2026-12-17T11:00:00Z',
    })
    server.runs = [older]
    renderStudio()
    const archive = openRunArchive()
    fireEvent.click(await archive.findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await archive.findByRole('button', { name: 'Open replay' }))
    const displayed = within(screen.getByLabelText('Displayed run'))
    expect(await displayed.findByText(older.id)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to arena' }))

    server.runs = [newer, older]
    server.framesByRun = {
      [newer.id]: [makeFrame(0, { runId: newer.id }), makeFrame(1, { runId: newer.id })],
    }
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }))
    expect(screen.getByText('Loading latest replay…')).toHaveAttribute('role', 'status')
    expect(await displayed.findByText(newer.id)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Saved runs' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Rover Arena' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled()
  })

  it('does not silently fall back if the newest recording is unplayable', async () => {
    const newest = makeRunListItem({
      id: 'no-samples',
      scenarioName: 'Interrupted run',
      status: 'aborted',
    })
    server.runs = [newest, makeRunListItem()]
    server.framesByRun = { [newest.id]: [] }
    renderStudio()
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Latest replay unavailable: No playable telemetry was saved for this run.',
    )
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
    expect(fetchCall(RUN_DETAIL + '/frames')).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Replay' })).not.toHaveAttribute('aria-disabled')
  })

  it('reports that no recordings exist instead of opening the archive', async () => {
    renderStudio()
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }))
    expect(await screen.findByText('No saved runs to replay yet.')).toHaveAttribute(
      'role',
      'status',
    )
    expect(screen.queryByRole('dialog', { name: 'Saved runs' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
  })

  it('does not switch into a delayed latest replay after Run Archive opens', async () => {
    server.runs = [makeRunListItem()]
    const normalFetch = fetchMock.getMockImplementation()!
    let resolveFrames: (value: Response) => void = () => {}
    const pendingFrames = new Promise<Response>((resolve) => {
      resolveFrames = resolve
    })
    fetchMock.mockImplementation((input, init) =>
      input === RUN_DETAIL + '/frames' ? pendingFrames : normalFetch(input, init),
    )
    renderStudio()
    const replay = screen.getByRole('button', { name: 'Replay' })
    fireEvent.click(replay)
    expect(replay).toHaveAttribute('aria-disabled', 'true')
    await waitFor(() => expect(fetchCall(RUN_DETAIL + '/frames')).toBeTruthy())
    const archive = openRunArchive()
    await act(async () => {
      resolveFrames(jsonResponse(makeFramesResponse(server.frames)))
      await pendingFrames
    })
    expect(archive.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
  })

  it('ignores details arriving out of order and does not switch away from the selected row', async () => {
    const other = makeRunListItem({ id: 'wheel-slip-abc124', scenarioName: 'Saved slip run' })
    server.runs = [makeRunListItem(), other]
    const normalFetch = fetchMock.getMockImplementation()!
    let delayed: (value: Response) => void = () => {}
    const oldDetails = new Promise<Response>((resolve) => {
      delayed = resolve
    })
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      input === RUN_DETAIL ? oldDetails : normalFetch(input, init),
    )
    renderStudio()
    fireEvent.click(await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(screen.getByRole('button', { name: /Saved slip run/ }))
    const selected = within(screen.getByRole('region', { name: 'Selected run' }))
    expect(await selected.findByRole('heading', { name: 'Saved slip run' })).toBeInTheDocument()
    await act(async () => {
      delayed(jsonResponse(makeRunDetail()))
      await oldDetails
    })
    expect(selected.getByRole('heading', { name: 'Saved slip run' })).toBeInTheDocument()
    expect(selected.queryByRole('heading', { name: 'Nominal Patrol' })).not.toBeInTheDocument()
  })

  it('does not start late replay after the user selects a different recording', async () => {
    server.runs = [
      makeRunListItem(),
      makeRunListItem({ id: 'wheel-slip-abc124', scenarioName: 'Saved slip run' }),
    ]
    const normalFetch = fetchMock.getMockImplementation()!
    let delayed: (value: Response) => void = () => {}
    const oldFrames = new Promise<Response>((resolve) => {
      delayed = resolve
    })
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      input === RUN_DETAIL + '/frames' ? oldFrames : normalFetch(input, init),
    )
    renderStudio()
    fireEvent.click(await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open replay' }))
    expect(screen.getByRole('button', { name: /Opening replay/ })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /Saved slip run/ }))
    expect(await screen.findByRole('heading', { name: 'Saved slip run' })).toBeInTheDocument()
    await act(async () => {
      delayed(jsonResponse(makeFramesResponse(server.frames)))
      await oldFrames
    })
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Saved slip run' })).toBeInTheDocument()
  })

  it('does not leave Mission Control when a replay arrives after closing the archive', async () => {
    server.runs = [makeRunListItem()]
    const normalFetch = fetchMock.getMockImplementation()!
    let delayed: (value: Response) => void = () => {}
    const pendingFrames = new Promise<Response>((resolve) => {
      delayed = resolve
    })
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      input === RUN_DETAIL + '/frames' ? pendingFrames : normalFetch(input, init),
    )
    renderStudio()
    const archive = openRunArchive()
    fireEvent.click(await archive.findByRole('button', { name: /Nominal Patrol/ }))
    fireEvent.click(await archive.findByRole('button', { name: 'Open replay' }))
    expect(archive.getByRole('button', { name: /Opening replay/ })).toBeDisabled()
    fireEvent.click(archive.getByRole('button', { name: 'Close' }))
    await act(async () => {
      delayed(jsonResponse(makeFramesResponse(server.frames)))
      await pendingFrames
    })
    expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Mission Control' })).toHaveAttribute(
      'aria-current',
      'location',
    )
    expect(openRunArchive().getByRole('button', { name: 'Open replay' })).toBeEnabled()
  })

  it('refreshes on export, confirms deletion, and restores the active live run when its replay is removed', async () => {
    server.runs = [makeRunListItem()]
    const reads = () => fetchMock.mock.calls.filter(([path]) => path === '/api/runs').length
    renderStudio()
    fireEvent.click(await openRunArchive().findByRole('button', { name: /Nominal Patrol/ }))
    const exportLink = await screen.findByRole('link', { name: 'Export JSON' })
    exportLink.addEventListener('click', (event) => event.preventDefault(), { once: true })
    const before = reads()
    fireEvent.click(exportLink)
    await waitFor(() => expect(reads()).toBeGreaterThan(before))

    fireEvent.click(screen.getByRole('button', { name: 'Open replay' }))
    await screen.findByTestId('playback-bar')
    const next = makeRunMeta({ id: 'next-live-abc126', scenarioName: 'Another live run' })
    const socket = FakeWebSocket.instances[0]
    act(() => {
      socket.open()
      socket.emit({ type: 'run_started', run: next })
      socket.emit({ type: 'frame', runId: next.id, frame: makeFrame(9, { runId: next.id }) })
    })

    fireEvent.click(openRunArchive().getByRole('button', { name: 'Delete run' }))
    expect(fetchCall(RUN_DETAIL, 'DELETE')).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Delete recording' }))
    await waitFor(() => expect(fetchCall(RUN_DETAIL, 'DELETE')).toBeTruthy())
    await waitFor(() => expect(screen.queryByTestId('playback-bar')).not.toBeInTheDocument())
    expect(
      within(screen.getByLabelText('Displayed run')).getByText('Another live run'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Nominal Patrol/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('arena-time')).toHaveTextContent('0.45 s')
  })
})
