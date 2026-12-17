import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
import type { RunListItem, TelemetryFrame } from './types/generated'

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
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

let server: MockServer
let fetchMock: ReturnType<typeof vi.fn>

function fetchCall(path: string, method = 'GET'): RequestInit | undefined {
  const calls = fetchMock.mock.calls as [string, RequestInit | undefined][]
  const match = calls.find(([url, init]) => url === path && (init?.method ?? 'GET') === method)
  return match?.[1]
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
      if (path === `/api/runs/${TEST_RUN_ID}` && method === 'GET') {
        return jsonResponse(makeRunDetail())
      }
      if (path === `/api/runs/${TEST_RUN_ID}/frames` && method === 'GET') {
        return jsonResponse(makeFramesResponse(server.frames))
      }
      if (path === '/api/sim/start' && method === 'POST') {
        return jsonResponse({ run: makeRunMeta() })
      }
      if (path === '/api/sim/stop' && method === 'POST') {
        return jsonResponse({ ok: true, runId: TEST_RUN_ID })
      }
      return jsonResponse(
        { error: { code: 'run_not_found', message: `No route for ${method} ${path}` } },
        404,
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders the shell, loads scenarios and connects the live socket', async () => {
    render(<App />)

    expect(screen.getByRole('heading', { name: 'Wayfarer Twin' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Mission Control' })).toBeInTheDocument()
    expect(screen.getByText('Connecting')).toBeInTheDocument()

    expect(await screen.findByRole('option', { name: 'Nominal Patrol' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Wet Floor — Wheel Slip' })).toBeInTheDocument()
    expect(await screen.findByText(/3D preview unavailable/)).toBeInTheDocument()

    const socket = FakeWebSocket.instances[0]
    expect(socket.url).toMatch(/\/ws\/live$/)
    act(() => socket.open())
    expect(screen.getByText('Online')).toBeInTheDocument()
  })

  it('streams a live run over the socket and refreshes the saved runs list', async () => {
    render(<App />)
    await screen.findByRole('option', { name: 'Nominal Patrol' })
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
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()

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
    expect(screen.getByText('t = 0.25 s')).toBeInTheDocument()
    expect(screen.getByText('#5')).toBeInTheDocument()
    expect(screen.getByText(/Mission complete in 0\.25 s/)).toBeInTheDocument()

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
    expect(await screen.findByRole('button', { name: /Nominal Patrol/ })).toBeInTheDocument()
  })

  it('shows unavailable catalog state, supports retry, and preserves accessible landmarks', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: { code: 'internal_error', message: 'Try again later' } }, 500),
    )
    render(<App />)
    expect(screen.getByRole('link', { name: 'Skip to mission control' })).toHaveAttribute(
      'href',
      '#mission-control',
    )
    expect(screen.getByRole('main', { name: 'Mission Control workspace' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled()
    expect(await screen.findByText('Scenarios unavailable: Try again later')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('option', { name: 'Nominal Patrol' })).toBeInTheDocument()
  })

  it('loads a saved run and its frames from REST when clicked', async () => {
    server.runs = [makeRunListItem()]
    render(<App />)
    const runButton = await screen.findByRole('button', { name: /Nominal Patrol/ })
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled()

    fireEvent.click(runButton)

    expect(await screen.findByText(/3 frames · 2 events/)).toBeInTheDocument()
    expect(screen.getByText('Last saved frame t = 0.10 s · seq 2')).toBeInTheDocument()
    expect(screen.getByText('t = 0.10 s')).toBeInTheDocument()
    expect(fetchCall(`/api/runs/${TEST_RUN_ID}`)).toBeTruthy()
    expect(fetchCall(`/api/runs/${TEST_RUN_ID}/frames`)).toBeTruthy()
  })
})
