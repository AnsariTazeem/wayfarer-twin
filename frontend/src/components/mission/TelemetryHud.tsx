import type { TelemetryFrame, WorldSnapshot } from '../../types/generated'
import { CompassDial, DeviationPanel, LidarPolar } from '../sensors'
import { formatMetric, headingDegrees } from './missionModel'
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
  const { pose, expectedPose, odomPose, velocity, commanded, sensors, targetWaypoint, status } =
    frame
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
          <div className="mission-metric mission-metric--text">
            <dt>Target</dt>
            <dd>{target?.name ?? `Waypoint ${targetWaypoint}`}</dd>
          </div>
          <Metric label="Speed" value={velocity.v} unit="m/s" />
          <Metric label="Commanded speed" value={commanded.v} unit="m/s" />
          <Metric label="Turn rate" value={velocity.omega} unit="rad/s" />
          <Metric label="Commanded turn" value={commanded.omega} unit="rad/s" />
        </dl>
        <CompassDial pose={pose} expectedPose={expectedPose} odomPose={odomPose} target={target} />
      </section>
      <DeviationPanel frame={frame} />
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
      <LidarPolar scan={lidar} lidarSpec={world?.lidarSpec ?? null} />
    </div>
  )
}
