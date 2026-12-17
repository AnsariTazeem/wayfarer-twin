import type { TelemetryFrame } from '../../types/generated'
import { formatHeading, formatMeasurement } from './sensorMath'

import './sensors.css'

interface DeviationPanelProps {
  frame: Pick<TelemetryFrame, 'pose' | 'expectedPose' | 'odomPose' | 'error'> | null
}

// Nominal scenario bounds, not operating limits.
const METRICS = [
  { key: 'positionM', label: 'Position error', unit: 'm', precision: 2, nominalMax: 0.1, scale: 1 },
  {
    key: 'headingRad',
    label: 'Heading error',
    unit: '°',
    precision: 1,
    nominalMax: 5,
    scale: 180 / Math.PI,
  },
  {
    key: 'odomDriftM',
    label: 'Odometry drift',
    unit: 'm',
    precision: 2,
    nominalMax: 0.12,
    scale: 1,
  },
] as const

export function DeviationPanel({ frame }: DeviationPanelProps) {
  const poses = [
    { label: 'Observed', key: 'observed', pose: frame?.pose },
    { label: 'Expected', key: 'expected', pose: frame?.expectedPose },
    { label: 'Odometry', key: 'odometry', pose: frame?.odomPose },
  ] as const
  return (
    <section className="sensor-widget deviation-panel" aria-label="Pose deviation">
      <h3 className="sensor-widget__title">Pose deviation</h3>
      <table aria-label="Pose comparison">
        <thead>
          <tr>
            <th scope="col">Reading</th>
            {poses.map(({ label, key }) => (
              <th scope="col" key={key}>
                <i data-series={key} aria-hidden="true" />
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(['x', 'y', 'theta'] as const).map((field) => (
            <tr key={field}>
              <th scope="row">{field === 'theta' ? 'Heading' : field.toUpperCase()}</th>
              {poses.map(({ key, pose }) => (
                <td key={key}>
                  {field === 'theta'
                    ? formatHeading(pose?.theta)
                    : formatMeasurement(pose?.[field], 2, 'm')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="deviation-panel__metrics">
        {METRICS.map(({ key, label, unit, precision, nominalMax, scale }) => {
          const measured = frame ? frame.error[key] * scale : null
          const value = measured != null && Number.isFinite(measured) ? measured : null
          const state = value === null ? 'quiet' : value > nominalMax ? 'warn' : 'good'
          return (
            <div key={key}>
              <dt>
                {label}
                <span className="sensor-widget__status" data-state={state}>
                  {state === 'quiet'
                    ? 'No reading'
                    : state === 'warn'
                      ? 'Above nominal'
                      : 'Nominal band'}
                </span>
              </dt>
              <dd>{formatMeasurement(value, precision, unit)}</dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
