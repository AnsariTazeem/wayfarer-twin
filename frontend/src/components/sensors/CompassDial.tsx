import type { Pose, Waypoint } from '../../types/generated'
import { formatHeading, waypointBearing } from './sensorMath'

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
  const arc = pose && bearing !== null ? readingArc(pose.theta, bearing) : undefined
  const targetDot = bearing !== null ? point(bearing, DIAL_RADIUS - 3) : null
  return (
    <figure className={'sensor-widget compass-dial' + (compact ? ' compass-dial--compact' : '')}>
      {compact ? (
        <figcaption className="compass-dial__current">
          <span>Heading</span>
          <strong>{formatHeading(pose?.theta)}</strong>
        </figcaption>
      ) : (
        <figcaption className="sensor-widget__title">Heading compass</figcaption>
      )}
      <div className="compass-dial__body">
        <svg viewBox="0 0 120 120" role="img" aria-label="Heading compass, north is zero degrees">
          <circle className="compass-dial__ring" cx={CENTER} cy={CENTER} r={DIAL_RADIUS} />
          {Array.from({ length: 12 }, (_, i) => {
            const theta = (i * Math.PI) / 6
            const near = point(theta, i % 3 === 0 ? 34 : 37)
            const edge = point(theta, DIAL_RADIUS)
            return (
              <line
                key={i}
                className="compass-dial__tick"
                x1={near.x}
                y1={near.y}
                x2={edge.x}
                y2={edge.y}
              />
            )
          })}
          {CARDINALS.map(({ text, x, y }) => (
            <text key={text} x={x} y={y}>
              {text}
            </text>
          ))}
          {arc && <path className="compass-dial__bearing" d={arc} />}
          {targetDot && (
            <circle className="compass-dial__target" cx={targetDot.x} cy={targetDot.y} r={2.5} />
          )}
          {/* Draw shorter needles last so coincident headings do not hide their peers. */}
          {readings.map(({ series, theta, length }) => {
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
          <circle className="compass-dial__center" cx={CENTER} cy={CENTER} r={3} />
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
