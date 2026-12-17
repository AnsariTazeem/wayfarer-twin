import type { TelemetryFrame, WorldSnapshot } from '../../types/generated'
import { degrees, formatMetric, headingDegrees } from './missionModel'
import './mission.css'

interface MetricProps {
  label: string
  value: number | null | undefined
  unit?: string
  precision?: number
}

function Metric({ label, value, unit, precision = 2 }: MetricProps) {
  const reading = formatMetric(value, precision)
  return (
    <div className="mission-metric">
      <dt>{label}</dt>
      <dd>
        {reading}
        {unit && value != null && Number.isFinite(value) ? <span> {unit}</span> : null}
      </dd>
    </div>
  )
}

export function TelemetryHud({
  frame,
  world,
}: {
  frame: TelemetryFrame | null
  world: WorldSnapshot | null
}) {
  if (!frame) return <p className="mission-note">No telemetry for this view yet.</p>
  const { pose, velocity, commanded, error, sensors, targetWaypoint, status } = frame
  const { battery, lidar } = sensors
  const target = world?.waypoints.find(({ index }) => index === targetWaypoint)
  const statusText = status.charAt(0).toUpperCase() + status.slice(1)
  return (
    <div className="mission-hud">
      <section className="mission-card" aria-label="Position and motion">
        <header>
          <h3>Position and motion</h3>
          <span
            className="mission-tag"
            data-tone={status === 'aborted' ? 'fault' : status === 'blocked' ? 'warn' : 'good'}
          >
            {statusText}
          </span>
        </header>
        <dl>
          <Metric label="Observed X" value={pose.x} unit="m" />
          <Metric label="Observed Y" value={pose.y} unit="m" />
          <Metric label="Heading" value={headingDegrees(pose.theta)} unit="°" precision={0} />
          <div className="mission-metric">
            <dt>Target</dt>
            <dd>{target?.name ?? `Waypoint ${targetWaypoint}`}</dd>
          </div>
          <Metric label="Speed" value={velocity.v} unit="m/s" />
          <Metric label="Commanded speed" value={commanded.v} unit="m/s" />
          <Metric label="Turn rate" value={velocity.omega} unit="rad/s" />
          <Metric label="Commanded turn" value={commanded.omega} unit="rad/s" />
        </dl>
      </section>
      <section className="mission-card" aria-label="Tracking error">
        <h3>Tracking error</h3>
        <dl>
          <Metric label="Position error" value={error.positionM} unit="m" precision={3} />
          <Metric label="Heading error" value={degrees(error.headingRad)} unit="°" precision={1} />
          <Metric label="Odometry drift" value={error.odomDriftM} unit="m" precision={3} />
        </dl>
      </section>
      <section className="mission-card" aria-label="Battery and thermal">
        <h3>Battery and thermal</h3>
        <dl>
          <Metric label="Charge" value={battery.socPct} unit="%" precision={1} />
          <Metric label="Voltage" value={battery.voltageV} unit="V" />
          <Metric label="Current" value={battery.currentA} unit="A" />
          <Metric label="Power" value={battery.powerW} unit="W" precision={1} />
          <Metric label="Temperature" value={battery.temperatureC} unit="°C" precision={1} />
        </dl>
      </section>
      <section className="mission-card" aria-label="LiDAR summary">
        <header>
          <h3>LiDAR</h3>
          <span className="mission-tag" data-tone={lidar.valid ? 'good' : 'warn'}>
            {lidar.valid ? 'Valid scan' : 'No valid scan'}
          </span>
        </header>
        <dl>
          <Metric label="Minimum range" value={lidar.valid ? lidar.minRangeM : null} unit="m" />
          <Metric label="Front range" value={lidar.valid ? lidar.frontRangeM : null} unit="m" />
          <Metric label="Dropped scans" value={lidar.drops} precision={0} />
        </dl>
      </section>
    </div>
  )
}
