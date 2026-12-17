import { describe, expect, it } from 'vitest'

import type {
  EventMessage,
  FrameMessage,
  HelloMessage,
  RunFinishedMessage,
  RunStartedMessage,
} from '../types/generated'
import type { WsMessage } from '../types/ws'
import { makeEvent, makeFrame, makeRunMeta, makeSummary, TEST_RUN_ID } from '../test/fixtures'
import { initialLiveState, reduceLive } from './wsReducer'

describe('reduceLive', () => {
  it('restores an idle hello', () => {
    const hello: HelloMessage = {
      type: 'hello',
      activeRun: null,
      snapshotFrame: null,
      events: [],
      simSpeed: 1,
      simStatus: {
        running: false,
        runId: null,
        scenarioId: null,
        simTimeS: null,
        speed: 1,
      },
    }

    expect(reduceLive(initialLiveState, hello)).toEqual(initialLiveState)
  })

  it('restores an active run, snapshot frame and events from hello', () => {
    const run = makeRunMeta()
    const frame = makeFrame(7)
    const event = makeEvent({ eventSeq: 0 })
    const hello: HelloMessage = {
      type: 'hello',
      activeRun: run,
      snapshotFrame: frame,
      events: [event],
      simSpeed: 2,
      simStatus: {
        running: true,
        runId: TEST_RUN_ID,
        scenarioId: 'nominal-patrol',
        simTimeS: 0.35,
        speed: 2,
      },
    }

    const state = reduceLive(initialLiveState, hello)

    expect(state.activeRun).toEqual(run)
    expect(state.frame).toEqual(frame)
    expect(state.lastSeq).toBe(7)
    expect(state.events).toEqual([event])
    expect(state.lastEvent).toEqual(event)
    expect(state.missedFrames).toBe(0)
    expect(state.finished).toBeNull()
  })

  it('resets live state on run_started', () => {
    const previous = reduceLive(initialLiveState, {
      type: 'hello',
      activeRun: makeRunMeta(),
      snapshotFrame: makeFrame(3),
      events: [makeEvent()],
      simSpeed: 1,
      simStatus: {
        running: true,
        runId: TEST_RUN_ID,
        scenarioId: 'nominal-patrol',
        simTimeS: 0.15,
        speed: 1,
      },
    } satisfies HelloMessage)
    const run = makeRunMeta({
      id: 'wheel-slip-abcdef',
      scenarioId: 'wheel-slip',
      scenarioName: 'Wet Floor — Wheel Slip',
    })
    const message: RunStartedMessage = { type: 'run_started', run }

    const state = reduceLive(previous, message)

    expect(state).toEqual({
      activeRun: run,
      frame: null,
      lastSeq: null,
      missedFrames: 0,
      events: [],
      lastEvent: null,
      finished: null,
    })
  })

  it('advances frames, tolerates duplicates and out-of-order frames, and counts gaps', () => {
    const run = makeRunMeta()
    let state = reduceLive(initialLiveState, { type: 'run_started', run })

    const frame0: FrameMessage = { type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(0) }
    state = reduceLive(state, frame0)
    expect(state.frame?.seq).toBe(0)
    expect(state.lastSeq).toBe(0)
    expect(reduceLive(state, frame0)).toBe(state)

    const frame1: FrameMessage = { type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(1) }
    state = reduceLive(state, frame1)
    expect(state.frame?.seq).toBe(1)
    expect(state.missedFrames).toBe(0)

    const stale: FrameMessage = { type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(0) }
    expect(reduceLive(state, stale)).toBe(state)

    const frame5: FrameMessage = { type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(5) }
    state = reduceLive(state, frame5)
    expect(state.frame?.seq).toBe(5)
    expect(state.lastSeq).toBe(5)
    expect(state.missedFrames).toBe(3)

    const frame6: FrameMessage = { type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(6) }
    state = reduceLive(state, frame6)
    expect(state.frame?.seq).toBe(6)
    expect(state.missedFrames).toBe(3)
  })

  it('ignores frames and events for a different or missing run', () => {
    const run = makeRunMeta()
    const started = reduceLive(initialLiveState, { type: 'run_started', run })
    const foreignFrame: FrameMessage = {
      type: 'frame',
      runId: 'wheel-slip-ffffff',
      frame: makeFrame(0, { runId: 'wheel-slip-ffffff' }),
    }
    const foreignEvent: EventMessage = {
      type: 'event',
      runId: 'wheel-slip-ffffff',
      event: makeEvent({ runId: 'wheel-slip-ffffff' }),
    }

    expect(reduceLive(initialLiveState, foreignFrame)).toBe(initialLiveState)
    expect(reduceLive(started, foreignFrame)).toBe(started)
    expect(reduceLive(started, foreignEvent)).toBe(started)
  })

  it('ignores frames with the wrong schema version', () => {
    const run = makeRunMeta()
    const started = reduceLive(initialLiveState, { type: 'run_started', run })
    const badFrame = {
      type: 'frame',
      runId: TEST_RUN_ID,
      frame: { ...makeFrame(0), schemaVersion: '0.9' },
    } as unknown as WsMessage

    expect(reduceLive(started, badFrame)).toBe(started)
  })

  it('appends events once and tracks the latest event', () => {
    const run = makeRunMeta()
    let state = reduceLive(initialLiveState, { type: 'run_started', run })
    const first: EventMessage = { type: 'event', runId: TEST_RUN_ID, event: makeEvent() }
    const second: EventMessage = {
      type: 'event',
      runId: TEST_RUN_ID,
      event: makeEvent({
        eventSeq: 1,
        type: 'RUN_COMPLETED',
        t: 1,
        message: 'Mission complete',
        data: { durationS: 1, waypointsReached: 0 },
      }),
    }

    state = reduceLive(state, first)
    state = reduceLive(state, second)
    state = reduceLive(state, first)

    expect(state.events.map((event) => event.eventSeq)).toEqual([0, 1])
    expect(state.lastEvent?.eventSeq).toBe(1)
  })

  it('records the finished run and clears the active run', () => {
    const run = makeRunMeta()
    const summary = makeSummary()
    let state = reduceLive(initialLiveState, { type: 'run_started', run })
    state = reduceLive(state, {
      type: 'frame',
      runId: TEST_RUN_ID,
      frame: makeFrame(0),
    })
    const finishedRun = makeRunMeta({
      status: 'completed',
      endedAt: '2026-12-17T10:00:01.250Z',
      durationS: 1.0,
    })
    const finished: RunFinishedMessage = {
      type: 'run_finished',
      run: finishedRun,
      summary,
    }

    state = reduceLive(state, finished)

    expect(state.activeRun).toBeNull()
    expect(state.finished).toEqual({ run: finishedRun, summary })
    expect(state.frame?.seq).toBe(0)
    expect(state.lastEvent).toBeNull()
  })

  it('ignores run_finished for a different active run', () => {
    const run = makeRunMeta()
    const state = reduceLive(initialLiveState, { type: 'run_started', run })
    const foreignFinish: RunFinishedMessage = {
      type: 'run_finished',
      run: makeRunMeta({ id: 'wheel-slip-ffffff' }),
      summary: makeSummary(),
    }

    expect(reduceLive(state, foreignFinish)).toBe(state)
  })

  it('ignores unknown or malformed messages', () => {
    const state = reduceLive(initialLiveState, { type: 'run_started', run: makeRunMeta() })
    expect(reduceLive(state, { type: 'heartbeat' })).toBe(state)
    expect(reduceLive(state, { type: 'hello' })).toBe(state)
  })
})
