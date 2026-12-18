import { useEffect } from 'react'

import { HOSTED_SOCKET_PROTOCOL } from '../lib/api'
import { parseLiveMessage } from '../lib/liveMessages'
import type { WsMessage } from '../types/ws'

export type ConnectionStatus = 'connecting' | 'online' | 'reconnecting' | 'offline'
export type OpenLiveSocket = (signal: AbortSignal) => Promise<WebSocket | null>

const BACKOFF_MS = [500, 1000, 2000, 4000, 8000] as const

export function reconnectDelay(attempt: number): number {
  return BACKOFF_MS[Math.min(Math.max(0, attempt), BACKOFF_MS.length - 1)]
}

function liveSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return protocol + '//' + window.location.host + '/ws/live'
}

/** Reconnect with capped backoff, pausing until the browser is back online if offline. */
export function useLiveSocket(
  onMessage: (message: WsMessage) => void,
  onStatus: (status: ConnectionStatus) => void,
  openHostedSocket?: OpenLiveSocket,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let socket: WebSocket | null = null
    let opening: AbortController | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0

    const cancelRetry = () => {
      if (retryTimer !== null) clearTimeout(retryTimer)
      retryTimer = null
    }

    const disconnect = () => {
      opening?.abort()
      opening = null
      if (!socket) return
      socket.onopen = null
      socket.onmessage = null
      socket.onclose = null
      socket.close()
      socket = null
    }

    const scheduleReconnect = () => {
      if (disposed) return
      cancelRetry()
      if (!navigator.onLine) {
        onStatus('offline')
        return
      }
      onStatus('reconnecting')
      retryTimer = setTimeout(() => {
        retryTimer = null
        connect()
      }, reconnectDelay(attempt++))
    }

    const adopt = (connected: WebSocket) => {
      socket = connected
      connected.onopen = () => {
        if (disposed) return
        if (openHostedSocket && connected.protocol !== HOSTED_SOCKET_PROTOCOL) {
          disconnect()
          scheduleReconnect()
          return
        }
        attempt = 0
        onStatus('online')
      }
      connected.onmessage = (event: MessageEvent) => {
        if (disposed || typeof event.data !== 'string') return
        const message = parseLiveMessage(event.data)
        if (message) onMessage(message)
      }
      connected.onclose = () => {
        if (disposed) return
        socket = null
        scheduleReconnect()
      }
    }

    const connect = () => {
      if (disposed || socket || opening) return
      if (!navigator.onLine) {
        onStatus('offline')
        return
      }
      if (openHostedSocket) {
        const controller = new AbortController()
        opening = controller
        void openHostedSocket(controller.signal).then(
          (connected) => {
            if (disposed || opening !== controller) {
              connected?.close()
              return
            }
            opening = null
            if (connected) adopt(connected)
            else scheduleReconnect()
          },
          () => {
            if (disposed || opening !== controller) return
            opening = null
            scheduleReconnect()
          },
        )
        return
      }
      try {
        adopt(new WebSocket(liveSocketUrl()))
      } catch {
        scheduleReconnect()
      }
    }

    const handleOnline = () => {
      cancelRetry()
      if (!socket) {
        onStatus('reconnecting')
        connect()
      }
    }

    const handleOffline = () => {
      cancelRetry()
      disconnect()
      onStatus('offline')
    }

    onStatus('connecting')
    connect()
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)

    return () => {
      disposed = true
      cancelRetry()
      disconnect()
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [enabled, onMessage, onStatus, openHostedSocket])
}
