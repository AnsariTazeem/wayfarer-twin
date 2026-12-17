import { useEffect, useRef, useState } from 'react'

import type { WsMessage } from '../types/ws'

export type ConnectionStatus = 'connecting' | 'online' | 'reconnecting' | 'offline'

const BACKOFF_MS = [500, 1000, 2000, 4000, 8000] as const

function liveSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}/ws/live`
}

/**
 * Connect to /ws/live and reconnect forever with capped exponential backoff.
 * The latest callback is always invoked without re-opening the socket.
 */
export function useLiveSocket(
  onMessage: (message: WsMessage | { type: string }) => void,
): ConnectionStatus {
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const onMessageRef = useRef(onMessage)
  useEffect(() => {
    onMessageRef.current = onMessage
  }, [onMessage])

  useEffect(() => {
    let disposed = false
    let socket: WebSocket | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0

    const scheduleReconnect = () => {
      if (disposed) return
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false
      setStatus(offline ? 'offline' : 'reconnecting')
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]
      attempt += 1
      retryTimer = setTimeout(() => {
        retryTimer = null
        connect()
      }, delay)
    }

    const connect = () => {
      if (disposed) return
      try {
        socket = new WebSocket(liveSocketUrl())
      } catch {
        socket = null
        scheduleReconnect()
        return
      }
      socket.onopen = () => {
        if (disposed) return
        attempt = 0
        setStatus('online')
      }
      socket.onmessage = (event: MessageEvent) => {
        if (disposed || typeof event.data !== 'string') return
        let parsed: unknown
        try {
          parsed = JSON.parse(event.data)
        } catch {
          return
        }
        if (
          parsed &&
          typeof parsed === 'object' &&
          typeof (parsed as { type?: unknown }).type === 'string'
        ) {
          onMessageRef.current(parsed as WsMessage | { type: string })
        }
      }
      socket.onclose = () => {
        if (disposed) return
        socket = null
        scheduleReconnect()
      }
      socket.onerror = () => {
        // The close event that follows drives reconnection.
      }
    }

    connect()

    return () => {
      disposed = true
      if (retryTimer !== null) clearTimeout(retryTimer)
      if (socket) {
        socket.onopen = null
        socket.onmessage = null
        socket.onclose = null
        socket.onerror = null
        socket.close()
        socket = null
      }
    }
  }, [])

  return status
}
