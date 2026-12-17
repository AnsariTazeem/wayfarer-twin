import { Gauge, Pause, Play, StepBack, StepForward } from 'lucide-react'
import { useCallback, useId, useRef } from 'react'

import {
  REPLAY_SPEEDS,
  type ReplaySpeed,
  type ReplayState,
  type ReplayStore,
} from '../replay/replayStore'
import type { Event } from '../types/generated'
import { ReplayEventMarkers } from './ReplayEventMarkers'
import './playback.css'

interface PlaybackBarProps {
  replay: ReplayStore
  state: ReplayState
  selectedEventSeq?: number
  onSelectEvent?(event: Event): void
}

export function PlaybackBar({ replay, state, selectedEventSeq, onSelectEvent }: PlaybackBarProps) {
  const id = useId()
  const resume = useRef<ReplayState['source']>(null)
  const { source, playheadS, playing, speed } = state
  const selectEvent = useCallback(
    (event: Event) => {
      if (!source || replay.getSnapshot().source !== source || event.runId !== source.runId) return
      resume.current = null
      if (onSelectEvent) onSelectEvent(event)
      else replay.seekEvent(event.t)
    },
    [source, replay, onSelectEvent],
  )
  if (!source) return null
  const available =
    source.frames.length > 0 && Number.isFinite(source.durationS) && source.durationS > 0
  const duration = source.durationS
  const beginScrub = () => {
    resume.current = replay.getSnapshot().playing ? source : null
    if (resume.current) replay.pause()
  }
  const endScrub = () => {
    if (resume.current && resume.current === replay.getSnapshot().source) {
      resume.current = null
      // Do not jump to the start when the user lets go at the end.
      if (replay.getSnapshot().playheadS < duration) replay.play()
    }
  }

  return (
    <section className="playback-bar" aria-label="Saved run playback" data-testid="playback-bar">
      <div className="playback-heading">
        <label htmlFor={available ? id : undefined}>Replay timeline</label>
        <span className="playback-time" data-testid="playhead-time">
          <strong>{playheadS.toFixed(2)} s</strong> / {duration.toFixed(2)} s
        </span>
      </div>
      <div className="playback-controls">
        <div className="playback-shuttle" role="group" aria-label="Frame transport">
          <button
            type="button"
            className="button button-secondary"
            aria-label="Previous frame"
            disabled={!available || playheadS <= 0}
            onClick={() => replay.stepFrame(-1)}
          >
            <StepBack size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="button button-primary"
            data-testid="btn-play"
            disabled={!available}
            onClick={replay.toggle}
          >
            {playing ? (
              <Pause size={16} aria-hidden="true" />
            ) : (
              <Play size={16} aria-hidden="true" />
            )}
            {playing ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            className="button button-secondary"
            aria-label="Next frame"
            disabled={!available || playheadS >= (source.frames.at(-1)?.t ?? 0)}
            onClick={() => replay.stepFrame(1)}
          >
            <StepForward size={16} aria-hidden="true" />
          </button>
        </div>
        <label className="playback-rate">
          <Gauge size={15} aria-hidden="true" />
          <span>Playback speed</span>
          <select
            value={speed}
            onChange={(event) => replay.setSpeed(Number(event.target.value) as ReplaySpeed)}
            disabled={!available}
          >
            {REPLAY_SPEEDS.map((value) => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </select>
        </label>
      </div>
      {available ? (
        <>
          <div className="playback-timeline">
            <input
              id={id}
              type="range"
              min="0"
              max={duration}
              step="0.01"
              value={playheadS}
              aria-valuetext={
                playheadS.toFixed(2) + ' of ' + duration.toFixed(2) + ' simulation seconds'
              }
              onChange={(event) => replay.seek(Number(event.target.value))}
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.currentTarget.setPointerCapture?.(event.pointerId)
                beginScrub()
              }}
              onPointerUp={endScrub}
              onPointerCancel={endScrub}
              onLostPointerCapture={endScrub}
            />
            <ReplayEventMarkers
              key={source.runId}
              source={source}
              onSelectEvent={selectEvent}
              selectedEventSeq={selectedEventSeq}
            />
          </div>
        </>
      ) : (
        <p className="hint">No playable telemetry was saved for this run.</p>
      )}
    </section>
  )
}
