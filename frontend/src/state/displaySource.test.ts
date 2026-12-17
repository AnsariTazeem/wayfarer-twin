import { expect, it } from 'vitest'

import { makeReplaySource } from '../replay/replaySource'
import { createReplayStore } from '../replay/replayStore'
import { makeFrame, makeFramesResponse, makeRunDetail, makeRunMeta } from '../test/fixtures'
import { createDashboardStore } from './dashboardStore'
import { selectLiveDisplay, selectReplayDisplay } from './displaySource'

it('projects one replay time, run, floor frame, smooth pose and trail count while live advances independently', () => {
  const live = createDashboardStore()
  const replay = createReplayStore()
  const detail = makeRunDetail()
  const frames = [makeFrame(0), makeFrame(1), makeFrame(2)]
  replay.load(makeReplaySource(detail, makeFramesResponse(frames)), false)
  replay.seek(0.075)

  const other = makeRunMeta({ id: 'unsaved-live' })
  live.receive({ type: 'run_started', run: other })
  live.receive({ type: 'frame', runId: other.id, frame: makeFrame(92, { runId: other.id }) })
  const selected = selectReplayDisplay(replay.getSnapshot(), null)
  expect(selected.run?.id).toBe(detail.id)
  expect(selected.world).toBe(detail.world)
  expect(selected.events).toBe(detail.events)
  expect(selected.frame).toBe(frames[1])
  expect(selected.replay?.poses?.pose.x).toBeCloseTo((frames[1].pose.x + frames[2].pose.x) / 2)
  expect(selected.playheadS).toBe(0.075)
  expect(selected.visibleCount).toBe(2)

  const restored = selectLiveDisplay(live.getRaw(), null)
  expect(restored.run?.id).toBe(other.id)
  expect(restored.frame?.seq).toBe(92)
  expect(restored.replay).toBeUndefined()
  live.dispose()
})
