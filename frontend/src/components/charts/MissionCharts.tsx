import { Crosshair, Gauge, Thermometer } from 'lucide-react'
import { useState } from 'react'

import {
  TimeSeriesChart,
  type ChartSeries,
  type SeriesChartData,
  type Threshold,
} from './TimeSeriesChart'
import { useChartInspection } from './useChartInspection'
import './charts.css'

const tracking: readonly ChartSeries[] = [
  {
    id: 'position',
    label: 'Position error',
    unit: 'm',
    color: 'observed',
    read: (frame) => frame.error.positionM,
  },
  {
    id: 'heading',
    label: 'Heading error',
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
    unit: 'm/s',
    color: 'observed',
    read: (frame) => frame.velocity.v,
  },
  {
    id: 'command-speed',
    label: 'Commanded velocity',
    unit: 'm/s',
    color: 'reference',
    read: (frame) => frame.commanded.v,
  },
  {
    id: 'actual-turn',
    label: 'Angular velocity',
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
    unit: '%',
    color: 'observed',
    read: (frame) => frame.sensors.battery.socPct,
  },
  {
    id: 'temp',
    label: 'Temperature',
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
  const [visibleChannel, setVisibleChannel] = useState<string>(channels[0].title)
  const inspection = useChartInspection(props.frames, !!props.onSeek)
  const shared = props.onSeek ? { inspection, tooltipSeries: allSeries } : undefined
  if (!props.frames.length) {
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
    <div className="mission-charts">
      {compact && (
        <label className="studio-channel">
          <span>Signal</span>
          <select
            value={visibleChannel}
            onChange={(event) => setVisibleChannel(event.target.value)}
          >
            {channels.map(({ title }) => (
              <option key={title}>{title}</option>
            ))}
          </select>
        </label>
      )}
      {channels
        .filter(({ title }) => !compact || title === visibleChannel)
        .map((channel) => (
          <TimeSeriesChart key={channel.title} {...props} {...shared} {...channel} />
        ))}
    </div>
  )
}
