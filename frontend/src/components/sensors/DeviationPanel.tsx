import type { TelemetryFrame } from '../../types/generated'
import { formatMetric } from '../mission/missionModel'
import { formatHeading, formatMeasurement } from './sensorMath'

import './sensors.css'

interface DeviationPanelProps {
  compact?: boolean
  frame: Pick<TelemetryFrame, 'pose' | 'expectedPose' | 'odomPose' | 'error'> | null
}

// Nominal scenario bounds, not operating limits.
const METRICS = [
  { key: 'positionM', label: 'Position error', unit: 'm', precision: 3, nominalMax: 0.1, scale: 1 },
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
    precision: 3,
    nominalMax: 0.12,
    scale: 1,
  },
] as const

export function DeviationPanel({ frame, compact = false }: DeviationPanelProps) {
  const poses = [
    { label: 'Observed', shortLabel: 'Obs.', key: 'observed', pose: frame?.pose },
    { label: 'Expected', shortLabel: 'Exp.', key: 'expected', pose: frame?.expectedPose },
    { label: 'Odometry', shortLabel: 'Odom.', key: 'odometry', pose: frame?.odomPose },
  ] as const
  return (
    <section className="sensor-widget deviation-panel" aria-label="Pose deviation">
      {!compact && <h3 className="sensor-widget__title">Pose deviation</h3>}
      <table aria-label="Pose comparison">
        <thead>
          <tr>
            <th scope="col">{compact ? 'Tracking' : 'Reading'}</th>
            {poses.map(({ label, shortLabel, key }) => (
              <th
                scope="col"
                key={key}
                data-series={compact ? key : undefined}
                aria-label={compact ? label : undefined}
                title={compact ? label : undefined}
              >
                {!compact && <i data-series={key} aria-hidden="true" />}
                {compact ? shortLabel : label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(['x', 'y', 'theta'] as const).map((field) => (
            <tr key={field}>
              <th scope="row">
                {field === 'theta' ? 'Heading' : field.toUpperCase() + (compact ? ' (m)' : '')}
              </th>
              {poses.map(({ key, pose }) => (
                <td key={key}>
                  {field === 'theta'
                    ? formatHeading(pose?.theta)
                    : compact
                      ? formatMetric(pose?.[field], 2)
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
            <div
              key={key}
              data-state={state}
              title={
                label +
                ': ' +
                (state === 'quiet'
                  ? 'No reading'
                  : state === 'warn'
                    ? 'Above nominal'
                    : 'Nominal band')
              }
            >
              <dt>
                {compact
                  ? {
                      positionM: 'Pos. error',
                      headingRad: 'Angle error',
                      odomDriftM: 'Odom. drift',
                    }[key]
                  : label}
                {(!compact || state === 'warn') && (
                  <span className="sensor-widget__status" data-state={state}>
                    {compact ? (
                      <span aria-label="Above nominal"> ↑</span>
                    ) : state === 'quiet' ? (
                      'No reading'
                    ) : state === 'warn' ? (
                      'Above nominal'
                    ) : (
                      'Nominal band'
                    )}
                  </span>
                )}
              </dt>
              <dd>{formatMeasurement(value, precision, unit)}</dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
