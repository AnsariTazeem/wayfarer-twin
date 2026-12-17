import type { RunDetail, RunSummary } from '../../types/generated'
import { archiveDate, archiveValue } from './archiveModel'

const SUMMARY_FIELDS: ReadonlyArray<
  [
    label: string,
    field: keyof Omit<RunSummary, 'eventCounts' | 'status'>,
    precision: number,
    unit: string,
  ]
> = [
  ['Distance', 'distanceM', 2, ' m'],
  ['Max position error', 'maxPositionErrorM', 2, ' m'],
  ['Position RMSE', 'rmsePositionErrorM', 2, ' m'],
  ['Max heading error', 'maxHeadingErrorDeg', 1, '°'],
  ['Max odometry drift', 'maxOdomDriftM', 2, ' m'],
  ['Waypoints reached', 'waypointsReached', 0, ''],
  ['Battery at end', 'finalBatteryPct', 1, '%'],
  ['Max temperature', 'maxTempC', 1, ' °C'],
  ['LiDAR drops', 'lidarDrops', 0, ''],
]

export function RunDetailPanel({ detail }: { detail: RunDetail }) {
  const events = [...detail.events].sort((a, b) => a.eventSeq - b.eventSeq)
  return (
    <div className="run-archive__detail-body">
      <header className="run-archive__detail-title">
        <h3>{detail.scenarioName}</h3>
        <span className="run-archive__badge" data-status={detail.status}>
          {detail.status}
        </span>
      </header>
      <p className="run-archive__mono">{detail.id}</p>
      <dl className="run-archive__facts" aria-label="Run metadata">
        <div>
          <dt>Started</dt>
          <dd>
            <time dateTime={detail.startedAt}>{archiveDate(detail.startedAt)}</time>
          </dd>
        </div>
        <div>
          <dt>Ended</dt>
          <dd>
            {detail.endedAt ? (
              <time dateTime={detail.endedAt}>{archiveDate(detail.endedAt)}</time>
            ) : (
              '—'
            )}
          </dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{archiveValue(detail.durationS, 1, ' s')}</dd>
        </div>
        <div>
          <dt>Seed</dt>
          <dd>{detail.seed}</dd>
        </div>
      </dl>
      <h4>Telemetry summary</h4>
      {detail.summary ? (
        <dl className="run-archive__facts" aria-label="Run summary">
          {SUMMARY_FIELDS.map(([label, field, precision, unit]) => (
            <div key={field}>
              <dt>{label}</dt>
              <dd>{archiveValue(detail.summary?.[field], precision, unit)}</dd>
            </div>
          ))}
          <div>
            <dt>Warnings</dt>
            <dd>{detail.summary.eventCounts.warning}</dd>
          </div>
          <div>
            <dt>Critical events</dt>
            <dd>{detail.summary.eventCounts.critical}</dd>
          </div>
        </dl>
      ) : (
        <p>No summary was saved for this run.</p>
      )}
      <h4>Events</h4>
      {events.length ? (
        <ol className="run-archive__events" aria-label="Recorded events">
          {events.map((event) => (
            <li key={event.eventSeq}>
              <span className="run-archive__mono">T+{archiveValue(event.t, 2, ' s')}</span>
              <span data-severity={event.severity} className="run-archive__badge">
                {event.severity}
              </span>
              <span>{event.message}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p>No events were recorded.</p>
      )}
    </div>
  )
}
