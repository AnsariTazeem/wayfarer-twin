import { useState } from 'react'
import type { TelemetryFrame } from '../../types/generated'

type Input = 'pointer' | 'keyboard'
interface Selection {
  owner: string
  input: Input
  frames: readonly TelemetryFrame[]
  replay: boolean
  index: number
  frame: TelemetryFrame
}

/** Transient inspection of a recorded sample, independent of the playback clock. */
export function useChartInspection(frames: readonly TelemetryFrame[], replay: boolean) {
  const [selection, setSelection] = useState<Selection | null>(null)
  if (
    selection &&
    (selection.frames !== frames ||
      selection.replay !== replay ||
      frames[selection.index] !== selection.frame)
  ) {
    // A replaced recording or evicted live sample invalidates the entire selection.
    setSelection(null)
  }

  function show(owner: string, index: number, input: Input) {
    const frame = frames[index]
    if (!frame) return
    setSelection((last) =>
      last?.owner === owner && last.frame === frame && last.input === input
        ? last
        : { owner, index, input, frame, frames, replay },
    )
  }
  function clear(owner: string, input?: Input) {
    setSelection((last) =>
      last?.owner === owner && (!input || last.input === input) ? null : last,
    )
  }
  return { selection, show, clear }
}

export type ChartInspection = ReturnType<typeof useChartInspection>
