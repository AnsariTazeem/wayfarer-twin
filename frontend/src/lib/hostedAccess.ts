import type { OpenLiveSocket } from '../hooks/useLiveSocket'
import { HOSTED_SOCKET_PROTOCOL, type SimulatorApi } from './api'

export const opaqueCredential = /^[A-Za-z0-9_-]{1,512}$/

export type AccessMode =
  { kind: 'local' } | { kind: 'invalid' } | { kind: 'hosted'; origin: string }

export function accessMode(config: unknown): AccessMode {
  if (config === undefined) return { kind: 'local' }
  if (typeof config !== 'string' || config.trim() !== config) return { kind: 'invalid' }
  try {
    const address = new URL(config)
    if (
      address.protocol === 'https:' &&
      config.startsWith('https://') &&
      !address.username &&
      !address.password &&
      address.pathname === '/' &&
      !address.search &&
      !address.hash &&
      (config === address.origin || config === address.origin + '/')
    ) {
      return { kind: 'hosted', origin: address.origin }
    }
  } catch {
    // A supplied but invalid deployment setting must never fall back to same-origin mode.
  }
  return { kind: 'invalid' }
}

export function hostedSocket(origin: string, service: SimulatorApi): OpenLiveSocket {
  const url = new URL('/ws/live', origin)
  url.protocol = 'wss:'
  return async (signal) => {
    const { ticket } = await service.socketTicket(signal)
    if (signal.aborted) return null
    if (typeof ticket !== 'string' || !opaqueCredential.test(ticket))
      throw new Error('Invalid socket ticket')
    return new WebSocket(url.href, [HOSTED_SOCKET_PROTOCOL, 'wayfarer-ticket.' + ticket])
  }
}
