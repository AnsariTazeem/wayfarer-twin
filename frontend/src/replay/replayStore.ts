import { indexAtOrBefore, type ReplaySource } from './replaySource'

export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4] as const
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number]

export interface ReplayState {
  readonly source: ReplaySource | null
  readonly playheadS: number
  readonly playing: boolean
  readonly speed: ReplaySpeed
  /** Changes when consumers should discard interpolation from a prior view. */
  readonly seekVersion: number
}

type Listener = () => void
const MAX_WALL_DELTA_MS = 100

export function createReplayStore() {
  let state: ReplayState = { source: null, playheadS: 0, playing: false, speed: 1, seekVersion: 0 }
  const listeners = new Set<Listener>()
  const update = (next: ReplayState) => {
    if (
      next.source === state.source &&
      next.playheadS === state.playheadS &&
      next.playing === state.playing &&
      next.speed === state.speed &&
      next.seekVersion === state.seekVersion
    )
      return
    state = next
    listeners.forEach((listener) => listener())
  }
  const seek = (seconds: number) => {
    if (!state.source || Number.isNaN(seconds)) return
    const playheadS = Math.min(state.source.durationS, Math.max(0, seconds))
    update({
      ...state,
      playheadS,
      seekVersion: state.seekVersion + Number(playheadS !== state.playheadS),
    })
  }
  const play = () => {
    if (!state.source?.frames.length || state.source.durationS <= 0 || state.playing) return
    const restarting = state.playheadS >= state.source.durationS
    update({
      ...state,
      playheadS: restarting ? 0 : state.playheadS,
      seekVersion: state.seekVersion + Number(restarting),
      playing: true,
    })
  }
  const pause = () => update({ ...state, playing: false })
  const toggle = () => (state.playing ? pause() : play())
  return {
    getSnapshot: () => state,
    subscribe(listener: Listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    load(source: ReplaySource, autoplay = true) {
      update({
        ...state,
        source,
        playheadS: 0,
        seekVersion: state.seekVersion + 1,
        playing: autoplay && source.frames.length > 0 && source.durationS > 0,
      })
    },
    clear() {
      if (state.source)
        update({
          ...state,
          source: null,
          playheadS: 0,
          playing: false,
          seekVersion: state.seekVersion + 1,
        })
    },
    play,
    pause,
    toggle,
    setSpeed(speed: ReplaySpeed) {
      if (REPLAY_SPEEDS.includes(speed)) update({ ...state, speed })
    },
    seek,
    seekEvent(seconds: number) {
      if (!state.source || Number.isNaN(seconds)) return
      const playheadS = Math.min(state.source.durationS, Math.max(0, seconds))
      update({
        ...state,
        playheadS,
        playing: false,
        seekVersion: state.seekVersion + Number(playheadS !== state.playheadS),
      })
    },
    stepFrame(direction: -1 | 1) {
      const frames = state.source?.frames
      if (!frames?.length) return
      const before = indexAtOrBefore(frames, state.playheadS)
      const atFrame = frames[before]?.t === state.playheadS
      const next = direction === -1 && !atFrame ? before : before + direction
      const playheadS = next < 0 ? 0 : frames[Math.min(frames.length - 1, next)].t
      update({
        ...state,
        playheadS,
        playing: false,
        seekVersion: state.seekVersion + Number(playheadS !== state.playheadS),
      })
    },
    advance(elapsedWallMs: number) {
      if (!state.source || !state.playing || !Number.isFinite(elapsedWallMs) || elapsedWallMs <= 0)
        return
      const seconds = Math.min(elapsedWallMs, MAX_WALL_DELTA_MS) / 1000
      const next = Math.min(state.source.durationS, state.playheadS + seconds * state.speed)
      update({ ...state, playheadS: next, playing: next < state.source.durationS })
    },
  }
}

export type ReplayStore = ReturnType<typeof createReplayStore>
