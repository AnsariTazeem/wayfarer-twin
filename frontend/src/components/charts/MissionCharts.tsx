import { Crosshair, Gauge, Thermometer } from 'lucide-react'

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

/** Takes the same run frames and single time cursor used by the viewport. */
export function MissionCharts(props: SeriesChartData) {
  const inspection = useChartInspection(props.frames, !!props.onSeek)
  const shared = props.onSeek ? { inspection, tooltipSeries: allSeries } : undefined
  return (
    <div className="mission-charts">
      <TimeSeriesChart
        {...props}
        {...shared}
        title="Tracking Error"
        icon={Crosshair}
        series={tracking}
        include={trackingBounds}
      />
      <TimeSeriesChart {...props} {...shared} title="Velocity" icon={Gauge} series={velocity} />
      <TimeSeriesChart
        {...props}
        {...shared}
        title="Power & Thermal"
        icon={Thermometer}
        series={power}
        thresholds={powerLines}
        include={chargeBounds}
      />
    </div>
  )
}
