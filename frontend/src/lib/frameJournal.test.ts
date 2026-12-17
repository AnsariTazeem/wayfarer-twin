import { expect, it } from 'vitest'
import { makeFrame, makeRunMeta, TEST_RUN_ID } from '../test/fixtures'
import { FrameJournal, HISTORY_CAPACITY } from './frameJournal'

it('captures ordered frames before paint, preserves the current run on reconnect and bounds memory', () => {
  const j = new FrameJournal()
  const push = (seq: number, runId = TEST_RUN_ID) => {
    const m = { type: 'frame', runId, frame: makeFrame(seq, { runId }) }
    j.ingest(m)
  }
  const active = { type: 'run_started', run: makeRunMeta() }
  j.ingest(active)
  const ref = j.frames
  push(0)
  push(0)
  push(2)
  push(3, 'wrong')
  const hello = { type: 'hello', activeRun: active.run, snapshotFrame: makeFrame(4) }
  j.ingest(hello)
  expect(j.frames).toBe(ref)
  expect(j.frames.map((f) => f.seq)).toEqual([0, 2, 4])
  const cheapFrame = makeFrame(5)
  for (let i = 5; i < HISTORY_CAPACITY + 8; i++) {
    const msg = { type: 'frame', runId: TEST_RUN_ID, frame: { ...cheapFrame, seq: i } }
    j.ingest(msg)
  }
  expect(j.frames).toHaveLength(HISTORY_CAPACITY)
  const empty = { type: 'hello', activeRun: null, snapshotFrame: null }
  j.ingest(empty)
  expect(j.frames).toHaveLength(0)
})
