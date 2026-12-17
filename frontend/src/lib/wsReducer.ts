import type {
  Event,
  EventMessage,
  FrameMessage,
  HelloMessage,
  RunFinishedMessage,
  RunMeta,
  RunStartedMessage,
  RunSummary,
  TelemetryFrame,
} from '../types/generated'
import type { WsMessage } from '../types/ws'

export interface LiveState {
  activeRun: RunMeta | null
  frame: TelemetryFrame | null
  lastSeq: number | null
  missedFrames: number
  events: Event[]
  lastEvent: Event | null
  finished: { run: RunMeta; summary: RunSummary } | null
}

export const initialLiveState: LiveState = {
  activeRun: null,
  frame: null,
  lastSeq: null,
  missedFrames: 0,
  events: [],
  lastEvent: null,
  finished: null,
}

/** A parsed wire message; unknown `type` values are ignored by the reducer. */
export type LiveMessage = WsMessage | { type: string }

function isStaleSeq(state: LiveState, frame: TelemetryFrame): boolean {
  return state.lastSeq !== null && frame.seq <= state.lastSeq
}

export function reduceLive(state: LiveState, message: LiveMessage): LiveState {
  switch (message.type) {
    case 'hello': {
      const hello = message as HelloMessage
      if (!Array.isArray(hello.events)) return state
      return {
        activeRun: hello.activeRun,
        frame: hello.snapshotFrame,
        lastSeq: hello.snapshotFrame ? hello.snapshotFrame.seq : null,
        missedFrames: 0,
        events: hello.events,
        lastEvent: hello.events.length > 0 ? hello.events[hello.events.length - 1] : null,
        finished: null,
      }
    }
    case 'run_started': {
      const { run } = message as RunStartedMessage
      return {
        activeRun: run,
        frame: null,
        lastSeq: null,
        missedFrames: 0,
        events: [],
        lastEvent: null,
        finished: null,
      }
    }
    case 'frame': {
      const { frame, runId } = message as FrameMessage
      if (!state.activeRun || state.activeRun.id !== runId) return state
      const version = (frame as { schemaVersion?: string }).schemaVersion
      if (version !== '1.0') return state
      if (isStaleSeq(state, frame)) return state
      const gap =
        state.lastSeq !== null && frame.seq > state.lastSeq + 1 ? frame.seq - state.lastSeq - 1 : 0
      return {
        ...state,
        frame,
        lastSeq: frame.seq,
        missedFrames: state.missedFrames + gap,
      }
    }
    case 'event': {
      const { event, runId } = message as EventMessage
      if (!state.activeRun || state.activeRun.id !== runId) return state
      if (state.events.some((existing) => existing.eventSeq === event.eventSeq)) return state
      return {
        ...state,
        events: [...state.events, event],
        lastEvent: event,
      }
    }
    case 'run_finished': {
      const { run, summary } = message as RunFinishedMessage
      if (state.activeRun && state.activeRun.id !== run.id) return state
      return {
        ...state,
        activeRun: null,
        finished: { run, summary },
      }
    }
    default:
      return state
  }
}
