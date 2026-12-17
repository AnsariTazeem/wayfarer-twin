import { describe, expect, it, vi } from 'vitest'
import {
  makeFrame,
  makeFramesResponse,
  makePose,
  makeRunDetail,
  TEST_RUN_ID,
} from '../test/fixtures'
import { indexAtOrBefore, makeReplaySource, resolveReplayCursor } from './replaySource'
import { createReplayStore } from './replayStore'
import { applyPlaybackCommand, playbackCommandForKey } from './playbackKeys'

const sampleFrames = () => [
  makeFrame(0, {
    pose: makePose({ x: 0, theta: 3.1 }),
    expectedPose: makePose({ x: 2 }),
    odomPose: makePose({ x: 4 }),
    activeObstacles: [],
  }),
  makeFrame(4, {
    pose: makePose({ x: 4, theta: -3.1 }),
    expectedPose: makePose({ x: 6 }),
    odomPose: makePose({ x: 8 }),
    activeObstacles: ['crate'],
  }),
  makeFrame(9, {
    pose: makePose({ x: 9 }),
    expectedPose: makePose({ x: 11 }),
    odomPose: makePose({ x: 13 }),
  }),
]

const source = () =>
  makeReplaySource(makeRunDetail({ durationS: 0.55 }), makeFramesResponse(sampleFrames()))

describe('replay source', () => {
  it('uses floor samples for sensors and trail counts and the shortest pose interpolation', () => {
    const archive = source()
    const mid = resolveReplayCursor(archive, 0.1)
    expect(mid).toMatchObject({ runId: TEST_RUN_ID, playheadS: 0.1, index: 0, trailCount: 1 })
    expect(mid.frame).toBe(archive.frames[0])
    expect(mid.frame?.activeObstacles).toEqual([])
    expect(mid.poses?.pose.x).toBe(2)
    expect(Math.abs(mid.poses!.pose.theta)).toBeCloseTo(Math.PI)
    expect(mid.poses?.expectedPose.x).toBe(4)
    expect(mid.poses?.odomPose.x).toBe(6)
    expect(resolveReplayCursor(archive, 0.2)).toMatchObject({
      index: 1,
      trailCount: 2,
      frame: { activeObstacles: ['crate'] },
    })
    const terminal = resolveReplayCursor(archive, 10)
    expect(terminal).toMatchObject({
      playheadS: 0.55,
      index: 2,
      trailCount: 3,
      poses: { pose: { x: 9 } },
    })
    expect(resolveReplayCursor(archive, 0).trailCount).toBe(1)
  })

  it('rejects mixed or unordered archive data and does not invent an initial sample', () => {
    const detail = makeRunDetail()
    expect(() => makeReplaySource(detail, { runId: 'another-run', frames: [] })).toThrow(/match/u)
    expect(() =>
      makeReplaySource(detail, makeFramesResponse([makeFrame(0, { runId: 'another-run' })])),
    ).toThrow(/telemetry/u)
    expect(() =>
      makeReplaySource(detail, makeFramesResponse([makeFrame(2), makeFrame(1)])),
    ).toThrow(/order/u)
    expect(() =>
      makeReplaySource(detail, makeFramesResponse([makeFrame(1), makeFrame(2, { t: 0.05 })])),
    ).toThrow(/order/u)
    expect(() =>
      makeReplaySource({ ...detail, status: 'running' }, makeFramesResponse([])),
    ).toThrow(/match/u)
    expect(() =>
      makeReplaySource(
        { ...detail, events: [{ ...detail.events[0], runId: 'another-run' }] },
        makeFramesResponse([]),
      ),
    ).toThrow(/events/u)
    const late = makeReplaySource(detail, makeFramesResponse([makeFrame(5)]))
    expect(resolveReplayCursor(late, 0)).toMatchObject({
      index: -1,
      frame: null,
      poses: null,
      trailCount: 0,
    })
    expect(indexAtOrBefore([], 0)).toBe(-1)
  })
})

describe('playback clock', () => {
  it('advances in wall time at the chosen rate, caps long gaps, and restarts from terminal', () => {
    const replay = createReplayStore()
    const archive = source()
    replay.load(archive)
    expect(replay.getSnapshot()).toMatchObject({ playing: true, playheadS: 0, speed: 1 })
    replay.advance(50)
    expect(replay.getSnapshot().playheadS).toBeCloseTo(0.05)
    replay.setSpeed(4)
    replay.advance(50)
    expect(replay.getSnapshot().playheadS).toBeCloseTo(0.25)
    replay.advance(5000)
    expect(replay.getSnapshot()).toMatchObject({ playheadS: archive.durationS, playing: false })
    replay.play()
    replay.setSpeed(0.25)
    replay.advance(5000)
    expect(replay.getSnapshot().playheadS).toBeCloseTo(0.025)
    replay.pause()
    replay.advance(50)
    expect(replay.getSnapshot().playheadS).toBeCloseTo(0.025)
  })

  it('retains play while seeking but pauses and uses real timestamps for event seek and frame-step', () => {
    const replay = createReplayStore()
    replay.load(source())
    replay.seek(0.38)
    expect(replay.getSnapshot()).toMatchObject({ playing: true, playheadS: 0.38 })
    replay.stepFrame(-1)
    expect(replay.getSnapshot()).toMatchObject({ playing: false, playheadS: 0.2 })
    replay.stepFrame(-1)
    expect(replay.getSnapshot().playheadS).toBe(0)
    replay.stepFrame(1)
    expect(replay.getSnapshot().playheadS).toBe(0.2)
    replay.stepFrame(1)
    expect(replay.getSnapshot().playheadS).toBe(0.45)
    replay.play()
    replay.seekEvent(0.3)
    expect(replay.getSnapshot()).toMatchObject({ playing: false, playheadS: 0.3 })
    replay.seek(-3)
    expect(replay.getSnapshot().playheadS).toBe(0)
  })

  it('publishes stable snapshots, switches to a different source atomically, and leaves empty runs paused', () => {
    const replay = createReplayStore()
    const listener = vi.fn()
    const unsub = replay.subscribe(listener)
    const initial = replay.getSnapshot()
    replay.clear()
    replay.advance(50)
    expect(replay.getSnapshot()).toBe(initial)
    expect(listener).not.toHaveBeenCalled()
    replay.load(source())
    replay.seek(0.28)
    const empty = makeReplaySource(makeRunDetail({ id: 'empty', events: [] }), {
      runId: 'empty',
      frames: [],
    })
    replay.load(empty)
    expect(replay.getSnapshot()).toMatchObject({
      source: { runId: 'empty' },
      playing: false,
      playheadS: 0,
    })
    replay.play()
    expect(listener).toHaveBeenCalledTimes(3)
    unsub()
    replay.clear()
    expect(listener).toHaveBeenCalledTimes(3)
  })
})

it('uses replay-only keys with the requested steps and lets text, dialogs and modifiers keep native handling', () => {
  const context = { inReplay: true, modalOpen: false, editable: false, speed: 1 }
  expect(playbackCommandForKey({ key: ' ' }, context)).toEqual({ kind: 'toggle' })
  expect(playbackCommandForKey({ key: 'ArrowLeft' }, context)).toEqual({
    kind: 'offset',
    seconds: -0.2,
  })
  expect(playbackCommandForKey({ key: 'ArrowRight' }, { ...context, speed: 2 })).toEqual({
    kind: 'offset',
    seconds: 1,
  })
  expect(playbackCommandForKey({ key: 'ArrowRight', shiftKey: true }, context)).toEqual({
    kind: 'offset',
    seconds: 1,
  })
  expect(
    playbackCommandForKey({ key: 'ArrowRight', shiftKey: true }, { ...context, speed: 4 }),
  ).toEqual({ kind: 'offset', seconds: 5 })
  expect(playbackCommandForKey({ key: ' ' }, { ...context, modalOpen: true })).toBeNull()
  expect(playbackCommandForKey({ key: 'Home' }, { ...context, editable: true })).toBeNull()
  expect(playbackCommandForKey({ key: 'End' }, { ...context, inReplay: false })).toBeNull()
  expect(playbackCommandForKey({ key: 'ArrowLeft', ctrlKey: true }, context)).toBeNull()
  const replay = createReplayStore()
  replay.load(source())
  applyPlaybackCommand(replay, { kind: 'end' })
  expect(replay.getSnapshot().playheadS).toBe(0.55)
  applyPlaybackCommand(replay, { kind: 'start' })
  expect(replay.getSnapshot().playheadS).toBe(0)
})

it('only tells the stage to snap on discontinuities, not on ordinary ticks', () => {
  const replay = createReplayStore()
  replay.load(source())
  const initialVersion = replay.getSnapshot().seekVersion
  replay.advance(50)
  replay.setSpeed(2)
  expect(replay.getSnapshot().seekVersion).toBe(initialVersion)
  replay.seek(0.43)
  expect(replay.getSnapshot().seekVersion).toBe(initialVersion + 1)
  replay.seek(0.43)
  expect(replay.getSnapshot().seekVersion).toBe(initialVersion + 1)
  replay.advance(100)
  expect(replay.getSnapshot().seekVersion).toBe(initialVersion + 1)
  replay.play()
  expect(replay.getSnapshot().seekVersion).toBe(initialVersion + 2)
})
