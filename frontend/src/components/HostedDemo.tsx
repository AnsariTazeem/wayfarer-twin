import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react'

import type { OpenLiveSocket } from '../hooks/useLiveSocket'
import {
  ApiError,
  createApi,
  openHostedSession,
  revokeHostedSession,
  type SimulatorApi,
} from '../lib/api'
import { hostedSocket, opaqueCredential } from '../lib/hostedAccess'

export interface HostedConnection {
  api: SimulatorApi
  openSocket: OpenLiveSocket
  downloadRun(runId: string, filename: string): Promise<void>
}

const ENDED = 'Your simulator session ended. Retry to open a new session.'

interface Session {
  token: string
  expires: number
  requests: AbortController
}

type GuestNotice = { status: 'connecting' | 'error' | 'ended'; message: string }

export interface HostedStudioState {
  connection: HostedConnection | null
  notice: GuestNotice | null
  retry?: () => void
}

function readSession(payload: unknown): Session {
  if (typeof payload !== 'object' || payload === null) throw new Error('Invalid session')
  const { token, expiresAt } = payload as { token?: unknown; expiresAt?: unknown }
  if (typeof token !== 'string' || !opaqueCredential.test(token) || typeof expiresAt !== 'string') {
    throw new Error('Invalid session')
  }
  const expires = Date.parse(expiresAt)
  if (!Number.isFinite(expires) || expires <= Date.now())
    throw new Error('Invalid session lifetime')
  return { token, expires, requests: new AbortController() }
}

function openingError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'The simulator is at capacity. Wait a moment, then try again.'
    if (error.status === 503) return 'Could not open a rover session. Try again shortly.'
    if (error.status === 403) return 'This site is not allowed to connect to the simulator.'
  }
  return 'Could not reach the simulator. Check your connection and try again.'
}

export function HostedDemo({
  origin,
  view: View,
}: {
  origin: string
  view: ComponentType<{ hosted: HostedStudioState }>
}) {
  const [workspace, setWorkspace] = useState<{
    session: Session
    connection: HostedConnection
  } | null>(null)
  const [notice, setNotice] = useState<GuestNotice>({
    status: 'connecting',
    message: 'Connecting to the simulator.',
  })
  const [generation, setGeneration] = useState(0)
  const current = useRef<Session | null>(null)
  const opening = useRef<AbortController | null>(null)
  const session = workspace?.session

  const endSession = useCallback((expected: Session, message: string) => {
    if (current.current !== expected) return
    current.current = null
    expected.requests.abort()
    setNotice({ status: 'ended', message })
    setGeneration((value) => value + 1)
    setWorkspace(null)
  }, [])

  const startSession = useCallback(async () => {
    if (current.current || opening.current) return
    const controller = new AbortController()
    opening.current = controller
    setNotice({ status: 'connecting', message: 'Connecting to the simulator.' })
    try {
      const next = readSession(await openHostedSession(origin, controller.signal))
      if (controller.signal.aborted) {
        void revokeHostedSession(origin, next.token).catch(() => undefined)
        return
      }
      const api = createApi({
        origin,
        signal: next.requests.signal,
        getToken: () => {
          if (current.current !== next) return null
          if (Date.now() >= next.expires) {
            endSession(next, ENDED)
            return null
          }
          return next.token
        },
        onUnauthorized: () => endSession(next, ENDED),
      })
      const connection: HostedConnection = {
        api,
        openSocket: hostedSocket(origin, api),
        async downloadRun(runId, filename) {
          const blob = await api.getExport(runId)
          if (current.current !== next) return
          const href = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          anchor.href = href
          anchor.download = filename
          document.body.append(anchor)
          try {
            anchor.click()
          } finally {
            anchor.remove()
            window.setTimeout(() => URL.revokeObjectURL(href), 1000)
          }
        },
      }
      current.current = next
      setWorkspace({ session: next, connection })
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ status: 'error', message: openingError(error) })
    } finally {
      if (opening.current === controller) opening.current = null
    }
  }, [endSession, origin])

  useEffect(() => {
    let waiting = true
    const startWhenVisible = () => {
      if (!waiting || document.hidden) return
      waiting = false
      void startSession()
    }
    const leave = (event: PageTransitionEvent) => {
      if (event.persisted) return
      opening.current?.abort()
      const active = current.current
      if (!active) return
      current.current = null
      active.requests.abort()
      // Best effort on navigation; the server also expires detached workspaces.
      void revokeHostedSession(origin, active.token).catch(() => undefined)
    }
    queueMicrotask(startWhenVisible)
    document.addEventListener('visibilitychange', startWhenVisible)
    window.addEventListener('pagehide', leave)
    return () => {
      waiting = false
      document.removeEventListener('visibilitychange', startWhenVisible)
      window.removeEventListener('pagehide', leave)
      opening.current?.abort()
      opening.current = null
      current.current?.requests.abort()
    }
  }, [origin, startSession])

  useEffect(() => {
    if (!session) return
    const expire = () => endSession(session, ENDED)
    const timer = window.setTimeout(expire, session.expires - Date.now())
    const wake = () => {
      if (Date.now() >= session.expires) expire()
    }
    document.addEventListener('visibilitychange', wake)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [endSession, session])

  return (
    <View
      key={generation}
      hosted={{
        connection: workspace?.connection ?? null,
        notice: workspace ? null : notice,
        retry: workspace || notice.status === 'connecting' ? undefined : () => void startSession(),
      }}
    />
  )
}
