import type {
  FrameMessage,
  HelloMessage,
  RunStartedMessage,
  TelemetryFrame,
} from '../types/generated'

export const HISTORY_CAPACITY = 2400

/** Bounded display history. Capture wire frames before React can batch paints. */
export class FrameJournal {
  private run: string | null = null
  frames: TelemetryFrame[] = []
  private select(id: string | null) {
    if (id !== this.run) {
      this.run = id
      this.frames = []
    }
  }
  private add(f: TelemetryFrame | null) {
    if (
      !f ||
      !this.run ||
      f.runId !== this.run ||
      f.schemaVersion !== '1.0' ||
      this.frames.length >= HISTORY_CAPACITY
    )
      return
    const last = this.frames.at(-1)
    if (last && f.seq <= last.seq) return
    this.frames.push(f)
  }
  ingest(msg: { type: string }) {
    if (msg.type === 'hello') {
      const hello = msg as HelloMessage
      this.select(hello.activeRun?.id ?? null)
      this.add(hello.snapshotFrame)
    } else if (msg.type === 'run_started') {
      this.select((msg as RunStartedMessage).run.id)
    } else if (msg.type === 'frame') {
      const { runId, frame } = msg as FrameMessage
      if (runId === this.run) this.add(frame)
    }
  }
}
