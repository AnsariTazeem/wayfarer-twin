import { ChevronDown, Flag } from 'lucide-react'
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { formatEventTime, groupTimelineEvents, timelineEvents } from '../replay/eventMarkers'
import type { ReplaySource } from '../replay/replaySource'
import type { Event } from '../types/generated'
import { OPTION_PICKER_OPEN_EVENT } from './OptionPicker'

const eventName = (event: Event) => event.message || event.type.replaceAll('_', ' ').toLowerCase()
const seekLabel = (event: Event) =>
  'Seek to ' + eventName(event) + ', ' + formatEventTime(event.t) + ', ' + event.severity

function groupLabel(events: readonly Event[]) {
  const first = events[0],
    last = events[events.length - 1]
  return (
    'Show ' +
    events.length +
    ' events at ' +
    formatEventTime(first.t) +
    (last.t !== first.t ? ' to ' + formatEventTime(last.t) : '') +
    ' in the event list'
  )
}

function moveFocus(event: KeyboardEvent<HTMLElement>, list = false) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const previousKey = event.key === 'ArrowLeft' || (list && event.key === 'ArrowUp')
  const nextKey = event.key === 'ArrowRight' || (list && event.key === 'ArrowDown')
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
  const index = buttons.indexOf(event.target as HTMLButtonElement)
  if (index < 0) return
  let next: number
  if (previousKey) next = Math.max(0, index - 1)
  else if (nextKey) next = Math.min(buttons.length - 1, index + 1)
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = buttons.length - 1
  else return
  event.preventDefault()
  buttons[next].focus()
}

interface Props {
  source: ReplaySource
  selectedEventSeq?: number
  onSelectEvent(event: Event): void
}

export const ReplayEventMarkers = memo(function ReplayEventMarkers({
  source,
  selectedEventSeq,
  onSelectEvent,
}: Props) {
  const listId = useId()
  const rail = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLOListElement>(null)
  const listToggle = useRef<HTMLButtonElement>(null)
  const disclosure = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const requestedRow = useRef<number | null>(null)
  const listMode = useRef<'hover' | 'explicit' | null>(null)
  const leaveTimer = useRef<number>()
  const pressType = useRef<string>()
  const [width, setWidth] = useState(0)
  const [listOpen, setListOpen] = useState(false)
  const [hint, setHint] = useState('')
  const events = useMemo(
    () => timelineEvents(source.detail.events, source.runId, source.durationS),
    [source],
  )
  const groups = useMemo(
    () => groupTimelineEvents(events, source.durationS, width),
    [events, source.durationS, width],
  )

  const closeList = useCallback((restoreFocus = false) => {
    window.clearTimeout(leaveTimer.current)
    listMode.current = null
    requestedRow.current = null
    if (restoreFocus && list.current?.contains(document.activeElement)) {
      const trigger = opener.current?.isConnected ? opener.current : listToggle.current
      trigger?.focus({ preventScroll: true })
    }
    setListOpen(false)
  }, [])

  useEffect(() => () => window.clearTimeout(leaveTimer.current), [])

  useEffect(() => {
    if (!listOpen) return
    const dismissOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closeList(true)
    }
    const dismissOnOtherPopup = (event: globalThis.Event) => {
      if (event.target instanceof Node && !disclosure.current?.contains(event.target)) {
        closeList(true)
      }
    }
    const dismissOutside = (event: globalThis.Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (!disclosure.current?.contains(target) && !rail.current?.contains(target)) closeList()
    }
    document.addEventListener('keydown', dismissOnEscape)
    document.addEventListener(OPTION_PICKER_OPEN_EVENT, dismissOnOtherPopup)
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('focusin', dismissOutside)
    return () => {
      document.removeEventListener('keydown', dismissOnEscape)
      document.removeEventListener(OPTION_PICKER_OPEN_EVENT, dismissOnOtherPopup)
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('focusin', dismissOutside)
    }
  }, [closeList, listOpen])

  useLayoutEffect(() => {
    const element = rail.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    measure()
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure)
      observer.observe(element)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [events.length])

  useLayoutEffect(() => {
    if (listOpen && requestedRow.current !== null) {
      list.current
        ?.querySelector<HTMLButtonElement>('[data-seq="' + requestedRow.current + '"]')
        ?.focus()
      requestedRow.current = null
    }
  }, [listOpen])

  if (!events.length) return null
  const announceOpening = () =>
    disclosure.current?.dispatchEvent(
      new globalThis.Event(OPTION_PICKER_OPEN_EVENT, { bubbles: true }),
    )
  const openAt = (seq: number, trigger: HTMLButtonElement) => {
    window.clearTimeout(leaveTimer.current)
    listMode.current = 'explicit'
    opener.current = trigger
    if (listOpen)
      list.current?.querySelector<HTMLButtonElement>('[data-seq="' + seq + '"]')?.focus()
    else {
      announceOpening()
      requestedRow.current = seq
      setListOpen(true)
    }
  }
  return (
    <div className="replay-events">
      <div
        className="playback-markers"
        ref={rail}
        role="group"
        aria-label="Timeline events"
        onKeyDown={(event) => moveFocus(event)}
        onBlur={() => setHint('')}
      >
        {groups.map(({ position, events: members }) => {
          const first = members[0]
          const grouped = members.length > 1
          const label = grouped ? groupLabel(members) : seekLabel(first)
          const selected = members.some((event) => event.eventSeq === selectedEventSeq)
          return (
            <button
              key={first.eventSeq}
              type="button"
              className="playback-mark"
              style={{ left: position * 100 + '%' }}
              aria-label={label}
              title={label}
              aria-current={!grouped && selected ? 'true' : undefined}
              aria-controls={grouped && listOpen ? listId : undefined}
              data-selected={selected || undefined}
              data-tone={grouped ? undefined : first.severity}
              onFocus={() => setHint(label)}
              onPointerEnter={() => setHint(label)}
              onPointerLeave={() => setHint('')}
              onClick={(event) => {
                if (grouped) openAt(first.eventSeq, event.currentTarget)
                else onSelectEvent(first)
              }}
            >
              <span className="playback-mark-badge" aria-hidden="true">
                {grouped ? members.length > 99 ? '99+' : members.length : <Flag size={13} />}
              </span>
            </button>
          )
        })}
      </div>
      <div className="replay-event-caption">
        <div
          ref={disclosure}
          className="replay-list-disclosure"
          onPointerEnter={(event) => {
            if (event.pointerType !== 'mouse') return
            window.clearTimeout(leaveTimer.current)
            if (listOpen) return
            opener.current = listToggle.current
            listMode.current = 'hover'
            announceOpening()
            setListOpen(true)
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'mouse' || listMode.current !== 'hover') return
            window.clearTimeout(leaveTimer.current)
            leaveTimer.current = window.setTimeout(() => closeList(true), 100)
          }}
        >
          <button
            type="button"
            ref={listToggle}
            className="replay-list-toggle"
            aria-expanded={listOpen}
            aria-controls={listOpen ? listId : undefined}
            onPointerDown={(event) => {
              pressType.current = event.pointerType
            }}
            onClick={(event) => {
              const kind =
                'pointerType' in event.nativeEvent
                  ? event.nativeEvent.pointerType
                  : pressType.current
              if (event.detail > 0 && listMode.current === 'hover' && kind === 'mouse') return
              if (listOpen) closeList()
              else {
                opener.current = listToggle.current
                listMode.current = 'explicit'
                announceOpening()
                setListOpen(true)
              }
            }}
          >
            Event list ({events.length}) <ChevronDown size={14} aria-hidden="true" />
          </button>
          {listOpen && (
            <div className="replay-list-popup">
              <ol
                id={listId}
                ref={list}
                className="replay-event-list"
                aria-label="Replay timeline event list"
                onKeyDown={(event) => moveFocus(event, true)}
              >
                {events.map((event) => (
                  <li key={event.eventSeq}>
                    <button
                      type="button"
                      data-seq={event.eventSeq}
                      aria-label={seekLabel(event)}
                      aria-current={selectedEventSeq === event.eventSeq ? 'true' : undefined}
                      onClick={() => onSelectEvent(event)}
                    >
                      <span className="replay-event-stamp">{formatEventTime(event.t)}</span>
                      <span>
                        <span className="replay-event-level">{event.severity}</span>{' '}
                        {eventName(event)}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
        <span className="replay-mark-hint">
          {hint || 'Select a mark to seek. Numbered marks open the event list.'}
        </span>
      </div>
    </div>
  )
})
