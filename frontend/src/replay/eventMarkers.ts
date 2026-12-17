import type { Event } from '../types/generated'

const time = new Intl.NumberFormat('en', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
  useGrouping: false,
})
export const formatEventTime = (seconds: number) => 'T+' + time.format(seconds) + ' s'

export function timelineEvents(events: readonly Event[], runId: string, duration: number): Event[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  return events
    .filter(
      (event) =>
        event.runId === runId && Number.isFinite(event.t) && event.t >= 0 && event.t <= duration,
    )
    .sort((a, b) => a.t - b.t || a.eventSeq - b.eventSeq)
}

interface MarkerGroup {
  position: number
  events: Event[]
}

/** Each 44 px target gets at least 4 px of separation from the next target. */
export function groupTimelineEvents(
  events: readonly Event[],
  duration: number,
  width: number,
): MarkerGroup[] {
  const groups: MarkerGroup[] = []
  for (const event of events) {
    const position = event.t / duration
    const previous = groups.at(-1)
    if (previous && (position - previous.position) * width < 48) previous.events.push(event)
    else groups.push({ position, events: [event] })
  }
  return groups
}
