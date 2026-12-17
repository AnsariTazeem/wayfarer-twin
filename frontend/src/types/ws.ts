import type {
  EventMessage,
  FrameMessage,
  HelloMessage,
  RunFinishedMessage,
  RunStartedMessage,
} from './generated'

/** Server-to-client messages on /ws/live, discriminated by `type`. */
export type WsMessage =
  HelloMessage | RunStartedMessage | FrameMessage | EventMessage | RunFinishedMessage
