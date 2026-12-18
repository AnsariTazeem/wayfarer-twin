import type { TelemetryFrame, WorldSnapshot } from '../../types/generated'
import { CompassDial, DeviationPanel } from '../sensors'
import { formatHeading, waypointBearing } from '../sensors/sensorMath'
import { calibratedScan, scanStatus } from '../sensors/scanReadings'
import { formatMetric } from './missionModel'
import './mission.css'
import './instrumentRail.css'

function Meter({
  label,
  value,
  unit = '',
  precision = 2,
}: {
  label: string
  value?: number | null
  unit?: string
  precision?: number
}) {
  const available = value != null && Number.isFinite(value)
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {formatMetric(value, precision)}
        {available && unit ? ' ' + unit : ''}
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
  const target = world?.waypoints.find(({ index }) => index === frame?.targetWaypoint)
  const bearing = waypointBearing(frame?.pose ?? null, target ?? null)
  const scan = frame?.sensors.lidar ?? null
  const spec = world?.lidarSpec ?? null
  const displayed = calibratedScan(scan, spec)
  const battery = frame?.sensors.battery
  return (
    <div className="instrument-rail" aria-label="Rover telemetry" data-frame-seq={frame?.seq}>
      <section className="rail-navigation" aria-label="Heading and route">
        <CompassDial
          compact
          pose={frame?.pose ?? null}
          expectedPose={frame?.expectedPose ?? null}
          odomPose={frame?.odomPose ?? null}
          target={target}
        />
        <dl className="rail-route">
          <div className="rail-heading">
            <dt>
              <span className="compass-key compass-key--heading" aria-hidden="true" />
              Heading
            </dt>
            <dd>{formatHeading(frame?.pose.theta)}</dd>
          </div>
          <div className="rail-target">
            <dt>Target waypoint</dt>
            <dd>{target?.name ?? (frame ? 'Waypoint ' + frame.targetWaypoint : 'No target')}</dd>
          </div>
          <div className="rail-bearing">
            <dt>
              <span className="compass-key compass-key--bearing" aria-hidden="true" />
              Bearing
            </dt>
            <dd>{formatHeading(bearing ?? undefined)}</dd>
          </div>
          <div className="rail-state" data-state={frame?.status}>
            <dt>Rover status</dt>
            <dd>{frame?.status ?? 'Awaiting telemetry'}</dd>
          </div>
        </dl>
      </section>
      <DeviationPanel frame={frame} compact />
      <table className="rail-motion" aria-label="Position and motion">
        <thead>
          <tr>
            <th scope="col">Drive</th>
            <th scope="col" data-series="observed">
              Actual
            </th>
            <th scope="col" data-series="expected">
              Command
            </th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Speed', 'm/s', 'v'],
              ['Turn', 'rad/s', 'omega'],
            ] as const
          ).map(([label, unit, k]) => (
            <tr key={k}>
              <th scope="row">
                {label} <small>{unit}</small>
              </th>
              <td>{formatMetric(frame?.velocity[k], 2)}</td>
              <td>{formatMetric(frame?.commanded[k], 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="rail-instrument" aria-label="Battery and thermal">
        <h3>Power &amp; temperature</h3>
        <dl className="rail-readings">
          <Meter label="Charge" value={battery?.socPct} unit="%" precision={1} />
          <Meter label="Voltage" value={battery?.voltageV} unit="V" />
          <Meter label="Temp." value={battery?.temperatureC} unit="°C" precision={1} />
          <Meter label="Current" value={battery?.currentA} unit="A" />
          <Meter label="Power" value={battery?.powerW} unit="W" precision={1} />
        </dl>
      </section>
      <section className="rail-instrument" aria-label="LiDAR readings">
        <h3>
          LiDAR{' '}
          <span className="rail-scan-state" data-state={scan?.valid === false ? 'warn' : undefined}>
            {scanStatus(scan, spec, displayed)}
          </span>
        </h3>
        <dl className="rail-readings">
          <Meter label="Front" value={displayed?.scan.frontRangeM} unit="m" />
          <Meter label="Nearest" value={displayed?.scan.minRangeM} unit="m" />
          <Meter label="Drops" value={scan?.drops} precision={0} />
        </dl>
      </section>
    </div>
  )
}
