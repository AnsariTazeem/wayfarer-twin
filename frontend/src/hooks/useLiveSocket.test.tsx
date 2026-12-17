import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { reconnectDelay, useLiveSocket } from './useLiveSocket'

class TestSocket {
  static instances: TestSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: (() => void) | null = null
  constructor() {
    TestSocket.instances.push(this)
  }
  close() {
    this.onclose?.()
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  TestSocket.instances = []
})

it('caps reconnect backoff and immediately reconnects when the browser comes online', () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', TestSocket)
  const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true)
  const onStatus = vi.fn()
  const onMessage = vi.fn()
  const { unmount } = renderHook(() => useLiveSocket(onMessage, onStatus))
  expect([0, 1, 2, 3, 4, 5].map(reconnectDelay)).toEqual([500, 1000, 2000, 4000, 8000, 8000])
  expect(onStatus).toHaveBeenLastCalledWith('connecting')

  act(() => TestSocket.instances[0].close())
  expect(onStatus).toHaveBeenLastCalledWith('reconnecting')
  act(() => vi.advanceTimersByTime(499))
  expect(TestSocket.instances).toHaveLength(1)
  act(() => vi.advanceTimersByTime(1))
  expect(TestSocket.instances).toHaveLength(2)
  act(() => TestSocket.instances[1].close())
  act(() => vi.advanceTimersByTime(999))
  expect(TestSocket.instances).toHaveLength(2)
  act(() => vi.advanceTimersByTime(1))
  expect(TestSocket.instances).toHaveLength(3)

  online.mockReturnValue(false)
  act(() => window.dispatchEvent(new Event('offline')))
  expect(onStatus).toHaveBeenLastCalledWith('offline')
  act(() => vi.advanceTimersByTime(10_000))
  expect(TestSocket.instances).toHaveLength(3)
  online.mockReturnValue(true)
  act(() => window.dispatchEvent(new Event('online')))
  expect(TestSocket.instances).toHaveLength(4)
  act(() => TestSocket.instances[3].onopen?.())
  expect(onStatus).toHaveBeenLastCalledWith('online')
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})
