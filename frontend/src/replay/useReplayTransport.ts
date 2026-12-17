import { useEffect } from 'react'

import { applyPlaybackCommand, playbackCommandForKey } from './playbackKeys'
import type { ReplayStore } from './replayStore'

function hasNativeKeyHandling(event: KeyboardEvent): boolean {
  const target = event.target
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
    return true
  return event.key === ' ' && Boolean(target.closest('button, a[href], [role="button"]'))
}

export function useReplayTransport(replay: ReplayStore, active: boolean, playing: boolean) {
  useEffect(() => {
    if (!active || !playing) return
    let last: number | null = null
    let request: number | null = null
    const tick = (now: number) => {
      request = null
      if (document.hidden) last = null
      else {
        if (last !== null) replay.advance(now - last)
        last = now
      }
      if (replay.getSnapshot().playing) request = requestAnimationFrame(tick)
    }
    const resetWallClock = () => {
      last = null
    }
    request = requestAnimationFrame(tick)
    document.addEventListener('visibilitychange', resetWallClock)
    return () => {
      if (request !== null) cancelAnimationFrame(request)
      document.removeEventListener('visibilitychange', resetWallClock)
    }
  }, [active, playing, replay])

  useEffect(() => {
    if (!active) return
    const handleKey = (event: KeyboardEvent) => {
      const state = replay.getSnapshot()
      if (!state.source || event.defaultPrevented || (event.repeat && event.key === ' ')) return
      const command = playbackCommandForKey(event, {
        speed: state.speed,
        inReplay: true,
        modalOpen: Boolean(document.querySelector('dialog[open]')),
        editable: hasNativeKeyHandling(event),
      })
      if (command) {
        event.preventDefault()
        applyPlaybackCommand(replay, command)
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [active, replay])
}
