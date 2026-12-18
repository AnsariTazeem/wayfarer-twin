import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'

import App from './App'
import { mockDialogMethods } from './components/mission/dialog.test-utils'
import { accessMode } from './lib/hostedAccess'
import {
  makeRunDetail,
  makeRunListItem,
  makeScenario,
  makeWorld,
  TEST_RUN_ID,
} from './test/fixtures'

const origin = 'https://demo-backend.example'
const sessionToken = 'session-example'
const sessions = () => ({
  token: sessionToken,
  expiresAt: new Date(Date.now() + 60000).toISOString(),
})

class Socket {
  static created: Socket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: (() => void) | null = null
  protocol = 'wayfarer.v1'
  close = vi.fn()

  constructor(
    readonly url: string,
    readonly protocols?: string[],
  ) {
    Socket.created.push(this)
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function paths() {
  let ticket = 0
  return vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
    const path = new URL(url, origin).pathname
    if (path === '/api/access/session') return json(sessions())
    if (path === '/api/access/logout') return new Response(null, { status: 204 })
    if (path === '/api/access/ws-ticket') return json({ ticket: 'ticket-' + ++ticket })
    if (path === '/api/world') return json(makeWorld())
    if (path === '/api/scenarios') return json([makeScenario()])
    if (path === '/api/runs') return json([makeRunListItem()])
    if (path === '/api/runs/' + TEST_RUN_ID) return json(makeRunDetail())
    if (path === '/api/runs/' + TEST_RUN_ID + '/export')
      return json({ formatVersion: '1.0', frames: [] })
    return json({}, 404)
  })
}

let restoreDialog: () => void
beforeEach(() => {
  Socket.created = []
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('WebSocket', Socket)
  restoreDialog = mockDialogMethods()
})
afterEach(() => {
  cleanup()
  restoreDialog()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('recognizes only an explicitly configured HTTPS origin, and invalid values make no requests', async () => {
  expect(accessMode(undefined)).toEqual({ kind: 'local' })
  expect(accessMode(origin + '/')).toEqual({ kind: 'hosted', origin })
  for (const value of [
    '',
    'http://demo-backend.example',
    'https://u:p@demo-backend.example',
    origin + '/app',
    origin + '?x=y',
    origin + '#fragment',
  ]) {
    expect(accessMode(value)).toEqual({ kind: 'invalid' })
  }
  const fetch = paths()
  vi.stubGlobal('fetch', fetch)
  render(<App backendOrigin="http://demo-backend.example" />)
  expect(screen.getByRole('alert')).toHaveTextContent('not configured')
  expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled()
  await act(async () => {})
  expect(fetch).not.toHaveBeenCalled()
  expect(Socket.created).toHaveLength(0)
})

it('keeps the ordinary local app and socket on the page origin without credentials', async () => {
  const fetch = paths()
  vi.stubGlobal('fetch', fetch)
  render(<App />)
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/scenarios', expect.anything()))
  expect(screen.queryByRole('button', { name: 'Start demo' })).not.toBeInTheDocument()
  expect(Socket.created[0].url).toBe('ws://' + window.location.host + '/ws/live')
  expect(Socket.created[0].protocols).toBeUndefined()
  for (const [path, request] of fetch.mock.calls) {
    expect(path).toMatch(/^\/api\//)
    expect(new Headers(request?.headers).get('Authorization')).toBeNull()
  }
})

it('renders the normal studio before its one hosted session is ready and then opens the protected socket', async () => {
  const fetch = paths()
  let admit: (value: Response) => void = () => {}
  const pending = new Promise<Response>((resolve) => {
    admit = resolve
  })
  fetch.mockReturnValueOnce(pending)
  vi.stubGlobal('fetch', fetch)
  const { unmount } = render(
    <StrictMode>
      <App backendOrigin={origin} />
    </StrictMode>,
  )
  const arena = screen.getByRole('region', { name: 'Rover Arena' })
  expect(within(arena).getByRole('button', { name: 'Start run' })).toBeDisabled()
  expect(within(arena).getByRole('button', { name: 'Replay' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Run Archive' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Start demo' })).not.toBeInTheDocument()
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  expect(Socket.created).toHaveLength(0)
  await act(async () => {
    admit(json(sessions()))
    await pending
  })
  expect(screen.getByRole('region', { name: 'Rover Arena' })).toBe(arena)
  await waitFor(() => expect(Socket.created).toHaveLength(1))
  const socket = Socket.created[0]
  expect(socket.url).toBe('wss://demo-backend.example/ws/live')
  expect(socket.protocols).toEqual(['wayfarer.v1', 'wayfarer-ticket.ticket-1'])
  expect(socket.url).not.toContain(sessionToken)
  act(() => socket.onopen?.())
  act(() => socket.onclose?.())
  await waitFor(() => expect(Socket.created).toHaveLength(2), { timeout: 2500 })
  expect(Socket.created[1].protocols).toEqual(['wayfarer.v1', 'wayfarer-ticket.ticket-2'])
  const bootstrap = fetch.mock.calls.filter(([url]) => url.endsWith('/api/access/session'))
  expect(bootstrap).toHaveLength(1)
  expect(bootstrap[0][1]).toMatchObject({ method: 'POST' })
  expect(bootstrap[0][1]?.body).toBeUndefined()
  expect(new Headers(bootstrap[0][1]?.headers).get('Authorization')).toBeNull()
  const calls = fetch.mock.calls.filter(([url]) => !url.endsWith('/api/access/session'))
  for (const [url, request] of calls) {
    expect(url).toMatch(/^https:\/\/demo-backend\.example\/api\//)
    expect(url).not.toContain(sessionToken)
    expect(new Headers(request?.headers).get('Authorization')).toBe('Bearer ' + sessionToken)
    expect(request).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error' })
  }
  expect(JSON.stringify(localStorage)).not.toContain(sessionToken)
  expect(JSON.stringify(sessionStorage)).not.toContain(sessionToken)

  fetch.mockRejectedValueOnce(new TypeError('offline'))
  act(() => window.dispatchEvent(new Event('pagehide')))
  expect(fetch.mock.calls.at(-1)?.[0]).toBe(origin + '/api/access/logout')
  unmount()
  expect(Socket.created[1].close).toHaveBeenCalled()
})

it('surfaces capacity without automatic allocation retries, then opens on a deliberate retry', async () => {
  const fetch = paths()
  fetch.mockResolvedValueOnce(json({ error: { code: 'capacity_reached', message: 'Busy' } }, 429))
  vi.stubGlobal('fetch', fetch)
  render(<App backendOrigin={origin} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('The simulator is at capacity')
  const retry = screen.getByRole('button', { name: 'Try again' })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(Socket.created).toHaveLength(0)
  fireEvent.click(retry)
  await waitFor(() => expect(Socket.created).toHaveLength(1))
})

it('does not resume an earlier tab workspace after remount', async () => {
  const fetch = paths()
  const fallback = fetch.getMockImplementation()!
  let visits = 0
  fetch.mockImplementation((url, init) =>
    url.endsWith('/api/access/session')
      ? Promise.resolve(json({ ...sessions(), token: 'visitor-' + ++visits }))
      : fallback(url, init),
  )
  vi.stubGlobal('fetch', fetch)
  const { unmount } = render(<App backendOrigin={origin} />)

  await screen.findByRole('heading', { name: 'Rover Arena' })
  await waitFor(() => expect(Socket.created).toHaveLength(1))
  expect(JSON.stringify(sessionStorage)).not.toContain('visitor-1')
  unmount()
  expect(Socket.created[0].close).toHaveBeenCalled()
  render(<App backendOrigin={origin} />)
  await act(async () => {})

  await screen.findByRole('heading', { name: 'Rover Arena' })
  await waitFor(() => expect(Socket.created).toHaveLength(2))
  expect(visits).toBe(2)
  const ticketCalls = fetch.mock.calls.filter(([url]) => url.endsWith('/api/access/ws-ticket'))
  expect(ticketCalls.map(([, init]) => new Headers(init?.headers).get('Authorization'))).toEqual([
    'Bearer visitor-1',
    'Bearer visitor-2',
  ])
})

it('downloads hosted archive exports with authorization rather than an archive URL in the DOM', async () => {
  const fetch = paths()
  vi.stubGlobal('fetch', fetch)
  const create = vi.fn<(blob: Blob) => string>(() => 'blob:https://demo-ui.example/export-test')
  const revoke = vi.fn()
  const BaseUrl = URL
  vi.stubGlobal(
    'URL',
    class extends BaseUrl {
      static createObjectURL = create
      static revokeObjectURL = revoke
    },
  )
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  render(<App backendOrigin={origin} />)

  const archiveButton = screen.getByRole('button', { name: 'Run Archive' })
  await waitFor(() => expect(archiveButton).toBeEnabled())
  fireEvent.click(archiveButton)
  const archive = within(screen.getByRole('dialog', { name: 'Saved runs' }))
  fireEvent.click(await archive.findByRole('button', { name: /Nominal Patrol/ }))
  const exportButton = await archive.findByRole('button', { name: 'Export JSON' })
  expect(archive.queryByRole('link', { name: 'Export JSON' })).not.toBeInTheDocument()
  fireEvent.click(exportButton)
  await waitFor(() => expect(click).toHaveBeenCalledOnce())
  expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(
    'wayfarer-run-' + TEST_RUN_ID + '.json',
  )
  const blob = create.mock.calls[0][0]
  expect(blob.type).toBe('application/json')
  expect(blob.size).toBeGreaterThan(0)
  expect(JSON.parse(await blob.text())).toEqual({ formatVersion: '1.0', frames: [] })
  const exported = fetch.mock.calls.find(
    ([url]) => url === origin + '/api/runs/' + TEST_RUN_ID + '/export',
  )
  expect(new Headers(exported?.[1]?.headers).get('Authorization')).toBe('Bearer ' + sessionToken)
})

it('ends access on a guarded 401 and rejects the outstanding ticket response', async () => {
  const fetch = paths()
  const fallback = fetch.getMockImplementation()!
  let finish: (response: Response) => void = () => {}
  let ticketSignal: AbortSignal | null | undefined
  const deferred = new Promise<Response>((resolve) => {
    finish = resolve
  })
  fetch.mockImplementation((url, init) => {
    if (url.endsWith('/api/access/ws-ticket')) {
      ticketSignal = init?.signal
      return deferred
    }
    if (url.endsWith('/api/scenarios')) return Promise.resolve(json({}, 401))
    return fallback(url, init)
  })
  vi.stubGlobal('fetch', fetch)
  render(<App backendOrigin={origin} />)

  expect(
    await screen.findByText('Your simulator session ended. Retry to open a new session.'),
  ).toBeInTheDocument()
  expect(ticketSignal?.aborted).toBe(true)
  await act(async () => {
    finish(json({ ticket: 'stale-ticket' }))
    await deferred
  })
  expect(Socket.created).toHaveLength(0)
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled()
})
