import { useId } from 'react'
import { Crosshair, Gauge, Thermometer } from 'lucide-react'

import {
  TimeSeriesChart,
  type ChartSeries,
  type SeriesChartData,
  type Threshold,
} from './TimeSeriesChart'
import { useChartInspection } from './useChartInspection'
import { nearestIndexByTime } from '../../lib/chartMath'
import { signalNumber } from './signalNumber'
import './charts.css'

const tracking: readonly ChartSeries[] = [
  {
    id: 'position',
    label: 'Position error',
    shortLabel: 'Position',
    unit: 'm',
    color: 'observed',
    read: (frame) => frame.error.positionM,
  },
  {
    id: 'heading',
    label: 'Heading error',
    shortLabel: 'Heading',
    unit: '°',
    color: 'secondary',
    axis: 'right',
    dash: [5, 3],
    read: (frame) => (frame.error.headingRad * 180) / Math.PI,
  },
]
const velocity: readonly ChartSeries[] = [
  {
    id: 'actual-speed',
    label: 'Actual velocity',
    shortLabel: 'Actual',
    unit: 'm/s',
    color: 'observed',
    read: (frame) => frame.velocity.v,
  },
  {
    id: 'command-speed',
    label: 'Commanded velocity',
    shortLabel: 'Command',
    unit: 'm/s',
    color: 'reference',
    read: (frame) => frame.commanded.v,
  },
  {
    id: 'actual-turn',
    label: 'Angular velocity',
    shortLabel: 'Turn',
    unit: 'rad/s',
    color: 'secondary',
    axis: 'right',
    dash: [1, 4],
    read: (frame) => frame.velocity.omega,
  },
]
const power: readonly ChartSeries[] = [
  {
    id: 'soc',
    label: 'Battery charge',
    shortLabel: 'Charge',
    unit: '%',
    color: 'observed',
    read: (frame) => frame.sensors.battery.socPct,
  },
  {
    id: 'temp',
    label: 'Temperature',
    shortLabel: 'Temp.',
    unit: '°C',
    color: 'secondary',
    axis: 'right',
    dash: [5, 3],
    read: (frame) => frame.sensors.battery.temperatureC,
  },
]
const powerLines: readonly Threshold[] = [
  { value: 14, axis: 'left', label: 'Low charge', color: 'warn' },
  { value: 52, axis: 'right', label: 'Warning', color: 'warn' },
  { value: 60, axis: 'right', label: 'Derate', color: 'fault' },
]
const trackingBounds = { left: [0, 0] } as const
const chargeBounds = { left: [0, 100] } as const

const allSeries = [...tracking, ...velocity, ...power]

const channels = [
  { title: 'Tracking Error', icon: Crosshair, series: tracking, include: trackingBounds },
  { title: 'Velocity', icon: Gauge, series: velocity },
  {
    title: 'Power & Thermal',
    icon: Thermometer,
    series: power,
    thresholds: powerLines,
    include: chargeBounds,
  },
] as const

/** All three instruments follow the same run, even when the playhead is paused. */
export function MissionCharts({ compact, ...props }: SeriesChartData & { compact?: boolean }) {
  const inspection = useChartInspection(props.frames, !!props.onSeek)
  const clockId = useId()
  const currentFrame =
    props.displayFrame !== undefined
      ? props.displayFrame
      : props.timeS === null
        ? null
        : (props.frames[nearestIndexByTime(props.frames, props.timeS)] ?? null)
  const clockFrame = inspection.selection?.frame ?? currentFrame
  const shared = compact || props.onSeek ? { inspection, tooltipSeries: allSeries } : undefined
  if (!props.frames.length && !compact) {
    return (
      <div className="signal-standby">
        <div className="signal-standby__grid">
          <p className="signal-standby__message">Waiting for telemetry</p>
        </div>
        <p>Start a run or open a recording to see its signals.</p>
        <ul aria-label="Available signal plots">
          {channels.map(({ title, icon: Icon, series }) => (
            <li key={title}>
              <Icon aria-hidden="true" />
              <span>{title}</span>
              <span className="signal-standby__units">
                {[...new Set(series.map(({ unit }) => unit))].join(' \u00b7 ')}
              </span>
            </li>
          ))}
        </ul>
      </div>
    )
  }
  return (
    <div className={compact ? 'mission-charts mission-charts--compact' : 'mission-charts'}>
      {compact && (
        <div className="signal-chart__stamp" id={clockId}>
          <span>{inspection.selection ? 'Inspect' : 'Current frame'}</span>{' '}
          <span>{clockFrame ? 'T+' + signalNumber.format(clockFrame.t) + ' s' : '—'}</span>
        </div>
      )}
      {channels.map((channel) => (
        <TimeSeriesChart
          key={channel.title}
          {...props}
          {...shared}
          {...channel}
          displayFrame={currentFrame}
          clockId={compact ? clockId : undefined}
          compact={compact}
        />
      ))}
    </div>
  )
}
