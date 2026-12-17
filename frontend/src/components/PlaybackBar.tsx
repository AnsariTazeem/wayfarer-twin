import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'
import { memo, useId, useRef } from 'react'

import {
  REPLAY_SPEEDS,
  type ReplaySpeed,
  type ReplayState,
  type ReplayStore,
} from '../replay/replayStore'
import type { Event } from '../types/generated'
import './playback.css'

const TimeMarkers = memo(function TimeMarkers({
  events,
  duration,
}: {
  events: readonly Event[]
  duration: number
}) {
  return (
    <div className="playback-markers" aria-hidden="true">
      {events
        .filter((event) => event.t >= 0 && event.t <= duration)
        .map((event) => (
          <span
            key={event.eventSeq}
            data-tone={event.severity}
            style={{ left: (event.t / duration) * 100 + '%' }}
          />
        ))}
    </div>
  )
})

export function PlaybackBar({ replay, state }: { replay: ReplayStore; state: ReplayState }) {
  const id = useId()
  const resume = useRef(false)
  const { source, playheadS, playing, speed } = state
  if (!source) return null
  const available = source.frames.length > 0 && source.durationS > 0
  const duration = source.durationS
  const beginScrub = () => {
    resume.current = replay.getSnapshot().playing
    if (resume.current) replay.pause()
  }
  const endScrub = () => {
    if (resume.current) {
      resume.current = false
      // Do not jump to the start when the user lets go at the end.
      if (replay.getSnapshot().playheadS < duration) replay.play()
    }
  }

  return (
    <section className="playback-bar" aria-label="Saved run playback" data-testid="playback-bar">
      <div className="playback-controls">
        <button
          type="button"
          className="button button-secondary"
          aria-label="Previous frame"
          disabled={!available || playheadS <= 0}
          onClick={() => replay.stepFrame(-1)}
        >
          <ChevronLeft size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="button button-primary"
          data-testid="btn-play"
          disabled={!available}
          onClick={replay.toggle}
        >
          {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
          {playing ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          className="button button-secondary"
          aria-label="Next frame"
          disabled={!available || playheadS >= (source.frames.at(-1)?.t ?? 0)}
          onClick={() => replay.stepFrame(1)}
        >
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <span className="playback-time" data-testid="playhead-time">
          {playheadS.toFixed(2)} s / {duration.toFixed(2)} s
        </span>
        <label className="playback-rate">
          Playback speed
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
          <label htmlFor={id} className="playback-label">
            Replay timeline
          </label>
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
            <TimeMarkers events={source.detail.events} duration={duration} />
          </div>
        </>
      ) : (
        <p className="hint">No playable telemetry was saved for this run.</p>
      )}
    </section>
  )
}
