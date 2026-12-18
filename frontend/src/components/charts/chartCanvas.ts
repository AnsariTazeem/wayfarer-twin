import type { Event, TelemetryFrame } from '../../types/generated'
import { downsampleIndices, niceTicks } from '../../lib/chartMath'

export type Axis = 'left' | 'right'
export type PlotColor =
  'observed' | 'reference' | 'odometry' | 'secondary' | 'good' | 'warn' | 'fault'

export interface ChartSeries {
  id: string
  label: string
  shortLabel?: string
  unit: string
  color: PlotColor
  axis?: Axis
  dash?: number[]
  read: (frame: TelemetryFrame) => number | null | undefined
}

export interface Threshold {
  value: number
  axis: Axis
  label: string
  color: PlotColor
}

// Match each legend swatch to its line, including when color is unavailable.
export function seriesDash(line: ChartSeries): number[] {
  return (
    line.dash ?? (line.color === 'reference' ? [5, 3] : line.color === 'odometry' ? [1, 4] : [])
  )
}

interface Dot {
  t: number
  v: number
  gap: boolean
}

interface PlotSeries extends ChartSeries {
  dots: Dot[]
}

interface AxisScale {
  ticks: number[]
  unit: string
}

export interface ChartPlot {
  first: number
  last: number
  end: number
  empty: boolean
  left: AxisScale
  right?: AxisScale
  series: PlotSeries[]
  events: readonly Event[]
  thresholds: readonly Threshold[]
}

export const PLOT_TOP = 16
export const PLOT_BOTTOM = 21

function axisOf(series: ChartSeries): Axis {
  return series.axis ?? 'left'
}

export function validReading(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function modelPlot(
  frames: readonly TelemetryFrame[],
  series: readonly ChartSeries[],
  events: readonly Event[],
  thresholds: readonly Threshold[],
  include?: Partial<Record<Axis, readonly [number, number]>>,
): ChartPlot {
  const bounds: Record<Axis, [number, number]> = {
    left: [...(include?.left ?? [Infinity, -Infinity])],
    right: [...(include?.right ?? [Infinity, -Infinity])],
  }
  function extend(axis: Axis, value: number) {
    bounds[axis][0] = Math.min(value, bounds[axis][0])
    bounds[axis][1] = Math.max(value, bounds[axis][1])
  }
  thresholds.forEach((line) => extend(line.axis, line.value))
  const lines = series.map((source) => {
    const values = frames.map(source.read)
    const missing = new Uint32Array(values.length + 1)
    const axis = axisOf(source)
    values.forEach((value, i) => {
      const valid = validReading(value)
      missing[i + 1] = missing[i] + (valid ? 0 : 1)
      if (valid) extend(axis, value)
    })
    const dots: Dot[] = []
    let previous = -1
    for (const index of downsampleIndices(values)) {
      const v = values[index]
      if (!validReading(v)) continue
      const gap = previous < 0 || missing[index] !== missing[previous + 1]
      dots.push({ t: frames[index].t, v, gap })
      previous = index
    }
    return { ...source, axis, dots }
  })
  function scale(axis: Axis): AxisScale {
    const unit = series.filter((line) => axisOf(line) === axis).map((line) => line.unit)
    return { ticks: niceTicks(...bounds[axis]), unit: [...new Set(unit)].join(' / ') }
  }
  const first = frames[0]?.t ?? 0
  const last = frames[frames.length - 1]?.t ?? first
  const run = frames[0]?.runId
  return {
    first,
    last,
    end: last > first ? last : first + 0.05,
    empty: !lines.some((line) => line.dots.length),
    left: scale('left'),
    right: series.some((line) => line.axis === 'right') ? scale('right') : undefined,
    series: lines,
    events: run
      ? events.filter((event) => event.runId === run && event.t >= first && event.t <= last)
      : [],
    thresholds,
  }
}

export function plotWidth(width: number, dual: boolean) {
  const left = 43
  const right = dual ? 43 : 12
  return { left, right, span: Math.max(1, width - left - right) }
}

export function pixelAtTime(time: number, width: number, plot: ChartPlot): number {
  const { left, span } = plotWidth(width, !!plot.right)
  return left + ((time - plot.first) / (plot.end - plot.first)) * span
}

export function timeAtPixel(x: number, width: number, plot: ChartPlot): number {
  const { left, span } = plotWidth(width, !!plot.right)
  return Math.min(
    plot.last,
    plot.first + Math.max(0, Math.min(1, (x - left) / span)) * (plot.end - plot.first),
  )
}

function niceLabel(value: number): string {
  return Number(value.toFixed(3)).toString()
}

interface Palette extends Record<PlotColor, string> {
  text: string
  grid: string
  font: string
}

export function chartPalette(node: Element): Palette {
  const css = getComputedStyle(node)
  function value(name: string, fallback: string) {
    return css.getPropertyValue(name).trim() || fallback
  }
  return {
    observed: value('--track-observed', css.color),
    reference: value('--track-reference', css.color),
    odometry: value('--track-odometry', css.color),
    secondary: value('--text-secondary', css.color),
    good: value('--signal-good', '#74d9aa'),
    warn: value('--signal-warn', '#f8bd70'),
    fault: value('--signal-fault', '#e89eaf'),
    text: value('--text-secondary', '#afbfc9'),
    grid: value('--line-subtle', '#33414c'),
    font: value('--font-data', 'monospace'),
  }
}

export function drawPlot(
  context: CanvasRenderingContext2D,
  plot: ChartPlot,
  width: number,
  height: number,
  palette: Palette,
  markLiveSample = false,
  compact = false,
): void {
  context.clearRect(0, 0, width, height)
  if (width < 95 || height < 50 || plot.empty) return
  const { left, span } = plotWidth(width, !!plot.right)
  const right = left + span
  const gridHeight = height - PLOT_TOP - PLOT_BOTTOM
  const bottom = PLOT_TOP + gridHeight
  const x = (time: number) => left + ((time - plot.first) / (plot.end - plot.first)) * span
  const y = (value: number, axis: Axis) => {
    const { ticks } = axis === 'right' && plot.right ? plot.right : plot.left
    return bottom - ((value - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * gridHeight
  }
  // In a shorter rail, thin the labelled ticks rather than shrinking their text.
  const axisTicks = (ticks: number[]) => {
    if (!compact || ticks.length <= 2) return ticks
    const count = Math.min(ticks.length, Math.max(2, Math.floor(gridHeight / 14) + 1))
    return Array.from(
      { length: count },
      (_, index) => ticks[Math.round((index * (ticks.length - 1)) / (count - 1))],
    )
  }
  context.font = '11px ' + palette.font
  context.textBaseline = 'middle'
  context.fillStyle = palette.text
  context.strokeStyle = palette.grid
  context.lineWidth = 1
  context.setLineDash([])
  context.textAlign = 'right'
  context.fillText(plot.left.unit, left - 5, 6)
  context.beginPath()
  for (const tick of axisTicks(plot.left.ticks)) {
    const yy = y(tick, 'left')
    context.moveTo(left, yy)
    context.lineTo(right, yy)
    context.fillText(niceLabel(tick), left - 5, yy)
  }
  context.stroke()
  if (plot.right) {
    context.textAlign = 'left'
    context.fillText(plot.right.unit, right + 5, 6)
    for (const tick of axisTicks(plot.right.ticks))
      context.fillText(niceLabel(tick), right + 5, y(tick, 'right'))
  }
  context.textAlign = 'left'
  context.fillText(niceLabel(plot.first) + ' s', left, height - 8)
  if (plot.first !== plot.last) {
    context.textAlign = 'right'
    context.fillText(niceLabel(plot.last) + ' s', right, height - 8)
  }

  const severity = { info: 1, warning: 2, critical: 3 }
  const marks = new Uint8Array(Math.ceil(width) + 1)
  for (const event of plot.events) {
    const at = Math.round(x(event.t))
    marks[at] = Math.max(marks[at], severity[event.severity])
  }
  for (let at = left; at <= right; at++) {
    if (!marks[at]) continue
    context.fillStyle =
      marks[at] === 3 ? palette.fault : marks[at] === 2 ? palette.warn : palette.text
    context.fillRect(at, PLOT_TOP, 2, marks[at] + 4)
  }
  const thresholdLabels: Record<Axis, number[]> = { left: [], right: [] }
  for (const line of plot.thresholds) {
    const yy = y(line.value, line.axis)
    context.strokeStyle = palette[line.color]
    context.fillStyle = palette[line.color]
    context.setLineDash([4, 3])
    context.beginPath()
    context.moveTo(left, yy)
    context.lineTo(right, yy)
    context.stroke()
    context.textAlign = line.axis === 'left' ? 'left' : 'right'
    const labelY = Math.max(PLOT_TOP + 7, yy - 6)
    if (!compact || thresholdLabels[line.axis].every((value) => Math.abs(value - labelY) >= 12)) {
      context.fillText(line.label, line.axis === 'left' ? left + 4 : right - 4, labelY)
      thresholdLabels[line.axis].push(labelY)
    }
  }
  context.lineWidth = 1.6
  context.lineJoin = 'round'
  context.lineCap = 'round'
  for (const line of plot.series) {
    const axis = line.axis ?? 'left'
    context.strokeStyle = palette[line.color]
    context.fillStyle = palette[line.color]
    context.setLineDash(seriesDash(line))
    context.beginPath()
    for (let index = 0; index < line.dots.length; index++) {
      const dot = line.dots[index]
      const xx = x(dot.t)
      const yy = y(dot.v, axis)
      if (dot.gap) {
        context.moveTo(xx, yy)
        if (!line.dots[index + 1] || line.dots[index + 1].gap)
          context.fillRect(xx - 1, yy - 1, 2, 2)
      } else {
        context.lineTo(xx, yy)
      }
    }
    context.stroke()
    const last = line.dots.at(-1)
    if (markLiveSample && last?.t === plot.last) {
      context.beginPath()
      context.arc(x(last.t), y(last.v, axis), 2.2, 0, 2 * Math.PI)
      context.fill()
    }
  }
}
