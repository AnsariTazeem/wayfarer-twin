import type { Pose, Waypoint } from '../../types/generated'
import { formatHeading, headingDegrees, waypointBearing } from './sensorMath'

import './sensors.css'

interface CompassDialProps {
  compact?: boolean
  pose: Pose | null
  expectedPose: Pose | null
  odomPose: Pose | null
  target?: Pick<Waypoint, 'x' | 'y' | 'name'> | null
}

const CENTER = 60
const DIAL_RADIUS = 40
const CARDINALS = [
  { text: 'N', x: CENTER, y: 11 },
  { text: 'E', x: 110, y: CENTER },
  { text: 'S', x: CENTER, y: 110 },
  { text: 'W', x: 10, y: CENTER },
]

function point(thetaRad: number, radius: number) {
  return { x: CENTER + Math.cos(thetaRad) * radius, y: CENTER - Math.sin(thetaRad) * radius }
}

function dialTicks(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const theta = (i * 2 * Math.PI) / count
    const cardinal = i % (count / 4) === 0
    return {
      id: i,
      cardinal,
      near: point(theta, cardinal ? 33 : 37),
      edge: point(theta, DIAL_RADIUS),
    }
  })
}

const ROUTE_TICKS = dialTicks(24)
const DETAIL_TICKS = dialTicks(12)

function readingArc(from: number, to: number): string | undefined {
  const delta = Math.atan2(Math.sin(to - from), Math.cos(to - from))
  if (Math.abs(delta) < 1e-6) return undefined
  const radius = DIAL_RADIUS - 3
  const start = point(from, radius)
  const end = point(to, radius)
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 0 ${delta < 0 ? 1 : 0} ${end.x} ${end.y}`
}

export function CompassDial({
  pose,
  expectedPose,
  odomPose,
  target = null,
  compact = false,
}: CompassDialProps) {
  const bearing = waypointBearing(pose, target)
  const readings = [
    { label: 'Observed', series: 'observed', theta: pose?.theta, length: 34 },
    { label: 'Expected', series: 'expected', theta: expectedPose?.theta, length: 28 },
    { label: 'Odometry', series: 'odometry', theta: odomPose?.theta, length: 22 },
  ] as const
  const heading = pose && Number.isFinite(pose.theta) ? headingDegrees(pose.theta) : null
  const arc =
    !compact && heading !== null && pose && bearing !== null
      ? readingArc(pose.theta, bearing)
      : undefined
  const targetPoint = bearing !== null ? point(bearing, DIAL_RADIUS + (compact ? 1 : -3)) : null
  return (
    <figure className={'sensor-widget compass-dial' + (compact ? ' compass-dial--compact' : '')}>
      {!compact && <figcaption className="sensor-widget__title">Heading compass</figcaption>}
      <div className="compass-dial__body">
        <svg viewBox="0 0 120 120" role="img" aria-label="Heading compass, north is zero degrees">
          {compact && (
            <>
              <circle className="compass-dial__bezel" cx={CENTER} cy={CENTER} r={57} />
              <path
                className="compass-dial__rose"
                d="M60 27 64 56 93 60 64 64 60 93 56 64 27 60 56 56Z"
              />
            </>
          )}
          <circle className="compass-dial__ring" cx={CENTER} cy={CENTER} r={DIAL_RADIUS} />
          {(compact ? ROUTE_TICKS : DETAIL_TICKS).map(({ id, cardinal, near, edge }) => (
            <line
              key={id}
              className="compass-dial__tick"
              data-cardinal={cardinal || undefined}
              x1={near.x}
              y1={near.y}
              x2={edge.x}
              y2={edge.y}
            />
          ))}
          {CARDINALS.map(({ text, x, y }) => (
            <text key={text} x={x} y={y} data-north={text === 'N' || undefined}>
              {text}
            </text>
          ))}
          {arc && <path className="compass-dial__bearing" d={arc} />}
          {!compact && targetPoint && (
            <circle
              className="compass-dial__target"
              cx={targetPoint.x}
              cy={targetPoint.y}
              r={2.5}
            />
          )}
          {compact && heading !== null && (
            <g
              className="compass-dial__heading-needle"
              transform={`rotate(${heading} ${CENTER} ${CENTER})`}
            >
              <path className="compass-dial__needle-tip" d="M60 25 68 60H52Z" />
              <path className="compass-dial__needle-tail" d="M52 60H68L60 95Z" />
            </g>
          )}
          {compact && targetPoint && (
            <path
              className="compass-dial__target-marker"
              d="M0 -3.75 3.75 0 0 3.75 -3.75 0Z"
              transform={`translate(${targetPoint.x} ${targetPoint.y})`}
            />
          )}
          {/* Draw shorter needles last so coincident headings do not hide their peers. */}
          {!compact &&
            readings.map(({ series, theta, length }) => {
              if (theta === undefined || !Number.isFinite(theta)) return null
              const end = point(theta, length)
              return (
                <line
                  key={series}
                  className="compass-dial__needle"
                  data-series={series}
                  x1={CENTER}
                  y1={CENTER}
                  x2={end.x}
                  y2={end.y}
                />
              )
            })}
          <circle className="compass-dial__center" cx={CENTER} cy={CENTER} r={compact ? 3.5 : 3} />
        </svg>
        {!compact && (
          <dl className="compass-dial__readings">
            {readings.map(({ series, label, theta }) => (
              <div key={series}>
                <dt>
                  <i data-series={series} aria-hidden="true" />
                  {label}
                </dt>
                <dd>{formatHeading(theta)}</dd>
              </div>
            ))}
            <div>
              <dt>Target</dt>
              <dd>{formatHeading(bearing ?? undefined)}</dd>
            </div>
          </dl>
        )}
      </div>
    </figure>
  )
}
