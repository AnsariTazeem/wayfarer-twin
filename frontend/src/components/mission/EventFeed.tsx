import { CircleAlert, Info, LocateFixed, OctagonAlert } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react'
import { formatEventTime } from '../../replay/eventMarkers'
import type { Event, TelemetryFrame } from '../../types/generated'
import { chronologicalEvents, formatMetric } from './missionModel'
import './mission.css'
import './event-location.css'

const SEVERITY = {
  info: { label: 'Info', tone: 'info', Icon: Info },
  warning: { label: 'Warning', tone: 'warn', Icon: CircleAlert },
  critical: { label: 'Critical', tone: 'fault', Icon: OctagonAlert },
} as const

interface EventFeedProps {
  events: readonly Event[]
  runId: string | null
  mode: 'live' | 'replay'
  playheadS?: number
  durationS?: number
  selectedEventSeq?: number
  detail?: ReactNode
  onSelectEvent?(event: Event): void
}

export function EventLocation({
  event,
  frame,
  located,
  showMessage,
  onLocate,
}: {
  event: Event
  frame: TelemetryFrame | null
  located: boolean
  showMessage: boolean
  onLocate(): void
}) {
  const description = useId()
  return (
    <div className="event-location" role="group" aria-label="Selected event location">
      <div id={description}>
        {showMessage ? <strong>{event.message}</strong> : null}
        <p>
          Event at {formatEventTime(event.t)}.{' '}
          {frame
            ? `Recorded rover pose at ${formatEventTime(frame.t)}: X ${formatMetric(frame.pose.x, 2)} m, Y ${formatMetric(frame.pose.y, 2)} m.`
            : 'No recorded rover pose at or before this event.'}
        </p>
      </div>
      <button
        type="button"
        className="button button-secondary"
        aria-describedby={description}
        disabled={!frame}
        onClick={onLocate}
      >
        <LocateFixed size={16} aria-hidden="true" />
        {located ? 'Show located pose' : 'Locate'}
      </button>
    </div>
  )
}

export function EventFeed({
  events,
  runId,
  mode,
  playheadS,
  durationS,
  selectedEventSeq,
  detail,
  onSelectEvent,
}: EventFeedProps) {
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
        const selected = mode === 'replay' && event.eventSeq === selectedEventSeq
        const selectable =
          mode === 'replay' &&
          onSelectEvent &&
          Number.isFinite(event.t) &&
          event.t >= 0 &&
          (durationS === undefined || event.t <= durationS)
        const content = (
          <>
            <span className="mission-event-time">
              {mode === 'replay' && Number.isFinite(event.t)
                ? formatEventTime(event.t)
                : `${formatMetric(event.t, 2)} s`}
            </span>
            <span className="mission-tag" data-tone={severity.tone}>
              <severity.Icon size={14} aria-hidden="true" />
              {severity.label}
            </span>
            <span className="mission-event-message">{event.message}</span>
          </>
        )
        return (
          <li key={`${event.runId}:${event.eventSeq}`} data-reached={reached || undefined}>
            {selectable ? (
              <button
                type="button"
                className="mission-event-row"
                aria-current={selected || undefined}
                onClick={() => onSelectEvent(event)}
              >
                {content}
              </button>
            ) : (
              <div className="mission-event-row">{content}</div>
            )}
            {selected ? detail : null}
          </li>
        )
      })}
    </ol>
  )
}
