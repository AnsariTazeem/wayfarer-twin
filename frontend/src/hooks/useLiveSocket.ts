import { useEffect } from 'react'

import { parseLiveMessage } from '../lib/liveMessages'
import type { WsMessage } from '../types/ws'

export type ConnectionStatus = 'connecting' | 'online' | 'reconnecting' | 'offline'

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
): void {
  useEffect(() => {
    let disposed = false
    let socket: WebSocket | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0

    const cancelRetry = () => {
      if (retryTimer !== null) clearTimeout(retryTimer)
      retryTimer = null
    }

    const disconnect = () => {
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

    const connect = () => {
      if (disposed || socket) return
      if (!navigator.onLine) {
        onStatus('offline')
        return
      }
      try {
        socket = new WebSocket(liveSocketUrl())
      } catch {
        scheduleReconnect()
        return
      }
      socket.onopen = () => {
        if (disposed) return
        attempt = 0
        onStatus('online')
      }
      socket.onmessage = (event: MessageEvent) => {
        if (disposed || typeof event.data !== 'string') return
        const message = parseLiveMessage(event.data)
        if (message) onMessage(message)
      }
      socket.onclose = () => {
        if (disposed) return
        socket = null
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
  }, [onMessage, onStatus])
}
