import { useEffect, useMemo, useRef } from 'react'
import type { Event } from '../../types/generated'
import { chronologicalEvents, formatMetric } from './missionModel'
import './mission.css'

const SEVERITY = {
  info: { label: 'Info', tone: 'info', symbol: 'i' },
  warning: { label: 'Warning', tone: 'warn', symbol: '!' },
  critical: { label: 'Critical', tone: 'fault', symbol: '×' },
} as const

interface EventFeedProps {
  events: readonly Event[]
  runId: string | null
  mode: 'live' | 'replay'
  playheadS?: number
  onSeek?(seconds: number): void
}

export function EventFeed({ events, runId, mode, playheadS, onSeek }: EventFeedProps) {
  const sorted = useMemo(
    () => chronologicalEvents(events.filter((event) => event.runId === runId)),
    [events, runId],
  )
  const list = useRef<HTMLOListElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    follow.current = true
  }, [runId, mode])
  useEffect(() => {
    const box = list.current
    if (box && mode === 'live' && follow.current) box.scrollTop = box.scrollHeight
  }, [mode, runId, sorted.length])

  if (!sorted.length) return <p className="mission-note">No mission events yet.</p>
  return (
    <ol
      className="mission-events"
      aria-label="Mission events"
      ref={list}
      onScroll={(event) => {
        const box = event.currentTarget
        follow.current = box.scrollHeight - (box.scrollTop + box.clientHeight) < 28
      }}
    >
      {sorted.map((event) => {
        const severity = SEVERITY[event.severity]
        const reached = mode === 'replay' && playheadS !== undefined && event.t <= playheadS
        const content = (
          <>
            <span className="mission-event-time">{formatMetric(event.t, 2)} s</span>
            <span className="mission-tag" data-tone={severity.tone}>
              <span aria-hidden="true">{severity.symbol}</span>
              {severity.label}
            </span>
            <span className="mission-event-message">{event.message}</span>
          </>
        )
        return (
          <li key={`${event.runId}:${event.eventSeq}`} data-reached={reached || undefined}>
            {mode === 'replay' && onSeek ? (
              <button type="button" className="mission-event-row" onClick={() => onSeek(event.t)}>
                {content}
              </button>
            ) : (
              <div className="mission-event-row">{content}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
