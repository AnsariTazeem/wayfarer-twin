import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeFrame, makeRunMeta, TEST_RUN_ID } from '../test/fixtures'
import { createDashboardStore } from './dashboardStore'

describe('dashboard store', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
  afterEach(() => vi.useRealTimers())

  it('captures raw frames immediately but publishes HUD frames at most 10 Hz', () => {
    const store = createDashboardStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribeHud(listener)
    store.receive({ type: 'run_started', run: makeRunMeta() })
    store.receive({ type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(0) })
    const count = listener.mock.calls.length
    store.receive({ type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(1) })
    store.receive({ type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(2) })

    expect(store.getRaw().history.map((frame) => frame.seq)).toEqual([0, 1, 2])
    expect(store.getRaw().live.frame?.seq).toBe(2)
    expect(store.getHud().live.frame?.seq).toBe(0)
    vi.advanceTimersByTime(99)
    expect(listener).toHaveBeenCalledTimes(count)
    vi.advanceTimersByTime(1)
    expect(listener).toHaveBeenCalledTimes(count + 1)
    expect(store.getHud().live.frame?.seq).toBe(2)
    unsubscribe()
    store.dispose()
  })

  it('marks a stalled active run stale, and restores snapshot and speed on reconnect', () => {
    const store = createDashboardStore()
    store.setConnection('online')
    expect(store.getHud().hasLiveSnapshot).toBe(false)
    const run = makeRunMeta()
    store.receive({ type: 'run_started', run })
    expect(store.getHud().hasLiveSnapshot).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(store.getHud().stale).toBe(false)
    vi.advanceTimersByTime(1)
    expect(store.getHud().stale).toBe(true)
    expect(store.getHud().connection).toBe('online')

    store.setConnection('reconnecting')
    expect(store.getHud().hasLiveSnapshot).toBe(false)
    store.receive({
      type: 'hello',
      activeRun: run,
      snapshotFrame: makeFrame(12),
      events: [],
      simSpeed: 4,
      simStatus: {
        running: true,
        runId: TEST_RUN_ID,
        scenarioId: run.scenarioId,
        simTimeS: 0.6,
        speed: 4,
      },
    })
    store.setConnection('online')
    expect(store.getHud().stale).toBe(false)
    expect(store.getHud().hasLiveSnapshot).toBe(true)
    expect(store.getHud().live.frame?.seq).toBe(12)
    expect(store.getRaw().liveSpeed).toBe(4)
    expect(store.getRaw().history.map((frame) => frame.seq)).toEqual([12])
    store.dispose()
  })
})

it('updates raw and HUD speed only for the currently active acknowledged run', () => {
  const store = createDashboardStore()
  const oldRun = makeRunMeta()
  store.receive({ type: 'run_started', run: oldRun })
  expect(store.confirmLiveSpeed(oldRun.id, 4)).toBe(true)
  expect(store.getRaw().liveSpeed).toBe(4)
  expect(store.getHud().liveSpeed).toBe(4)
  const newRun = makeRunMeta({ id: 'replacement', speed: 2 })
  store.receive({ type: 'run_started', run: newRun })
  expect(store.confirmLiveSpeed(oldRun.id, 1)).toBe(false)
  expect(store.confirmLiveSpeed(newRun.id, 10)).toBe(false)
  expect(store.getRaw().liveSpeed).toBe(2)
  expect(store.getHud().liveSpeed).toBe(2)
  store.dispose()
})
