import type { ReplayStore } from './replayStore'

interface PlaybackKey {
  key: string
  shiftKey?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}
interface KeyContext {
  speed: number
  inReplay: boolean
  modalOpen: boolean
  editable: boolean
}
type PlaybackCommand = { kind: 'toggle' | 'start' | 'end' } | { kind: 'offset'; seconds: number }

export function playbackCommandForKey(
  event: PlaybackKey,
  context: KeyContext,
): PlaybackCommand | null {
  if (
    !context.inReplay ||
    context.modalOpen ||
    context.editable ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  )
    return null
  switch (event.key) {
    case ' ':
      return event.shiftKey ? null : { kind: 'toggle' }
    case 'Home':
      return { kind: 'start' }
    case 'End':
      return { kind: 'end' }
    case 'ArrowLeft':
    case 'ArrowRight': {
      const fast = context.speed >= 2
      const seconds = event.shiftKey ? (fast ? 5 : 1) : fast ? 1 : 0.2
      return { kind: 'offset', seconds: event.key === 'ArrowLeft' ? -seconds : seconds }
    }
    default:
      return null
  }
}

export function applyPlaybackCommand(store: ReplayStore, command: PlaybackCommand): void {
  const { source, playheadS } = store.getSnapshot()
  if (!source) return
  if (command.kind === 'toggle') store.toggle()
  else if (command.kind === 'start') store.seek(0)
  else if (command.kind === 'end') store.seek(source.durationS)
  else if (command.kind === 'offset') store.seek(playheadS + command.seconds)
}
