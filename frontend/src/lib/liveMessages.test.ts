import { describe, expect, it } from 'vitest'

import { makeFrame, makeRunMeta, TEST_RUN_ID } from '../test/fixtures'
import { parseLiveMessage } from './liveMessages'

describe('live message parser', () => {
  it('ignores invalid JSON, future types and unrecognized frame schemas', () => {
    expect(parseLiveMessage('not-json')).toBeNull()
    expect(parseLiveMessage(JSON.stringify({ type: 'future_packet' }))).toBeNull()
    expect(parseLiveMessage(JSON.stringify({ type: 'frame', frame: null }))).toBeNull()
    expect(
      parseLiveMessage(
        JSON.stringify({
          type: 'frame',
          runId: TEST_RUN_ID,
          frame: { ...makeFrame(0), schemaVersion: '2.0' },
        }),
      ),
    ).toBeNull()
  })

  it('passes current telemetry and rejects a wrong-revision reconnect snapshot', () => {
    const current = { type: 'frame', runId: TEST_RUN_ID, frame: makeFrame(0) }
    expect(parseLiveMessage(JSON.stringify(current))).toEqual(current)
    expect(
      parseLiveMessage(
        JSON.stringify({
          type: 'hello',
          activeRun: makeRunMeta(),
          snapshotFrame: { ...makeFrame(1), schemaVersion: '2.0' },
          events: [],
        }),
      ),
    ).toBeNull()
  })
})
