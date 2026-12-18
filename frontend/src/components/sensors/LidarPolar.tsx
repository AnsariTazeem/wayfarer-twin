import { ScanLine } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useAppearance } from '../../theme/appearance'
import type { LidarData, LidarSpec } from '../../types/generated'
import { formatMeasurement, polarPoint } from './sensorMath'

import './sensors.css'

interface LidarPolarProps {
  scan: LidarData | null
  lidarSpec: LidarSpec | null
  compact?: boolean
}

const RAD_PER_DEG = Math.PI / 180
const RANGE_RINGS = [1, 2, 4]

type DisplayedScan = { scan: LidarData; spec: LidarSpec }

function canPlot(scan: LidarData | null, spec: LidarSpec | null): DisplayedScan | null {
  if (
    !scan?.valid ||
    !spec ||
    !Number.isFinite(spec.maxRangeM) ||
    spec.maxRangeM <= 0 ||
    !Number.isFinite(spec.angleStartDeg) ||
    !Number.isFinite(spec.angleEndDeg) ||
    spec.angleEndDeg <= spec.angleStartDeg ||
    spec.rays <= 0 ||
    scan.rangesM.length !== spec.rays
  ) {
    return null
  }
  return { scan, spec }
}

function lidarPalette(canvas: HTMLCanvasElement) {
  const css = getComputedStyle(canvas)
  const ink = (token: string) => css.getPropertyValue(token).trim() || css.color
  return {
    text: ink('--text-secondary'),
    grid: ink('--line-emphasis'),
    observed: ink('--track-observed'),
    font: css.getPropertyValue('--font-data').trim() || 'monospace',
  }
}

function drawPlot(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  data: DisplayedScan | null,
  palette: ReturnType<typeof lidarPalette>,
  compact: boolean,
) {
  if (width <= 0 || height <= 0) return
  const scale = Math.min(window.devicePixelRatio || 1, 2)
  const pixelWidth = Math.max(1, Math.round(width * scale))
  const pixelHeight = Math.max(1, Math.round(height * scale))
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0)
  ctx.clearRect(0, 0, width, height)

  if (!data) return
  const { text, grid, observed } = palette
  const x = width / 2
  const y = height / 2
  const radius = Math.max(1, Math.min(x, y) - (compact ? 5 : 13))
  const maxRange = data.spec.maxRangeM
  const radii = [...RANGE_RINGS.filter((range) => range < maxRange), maxRange]

  ctx.lineWidth = 1
  ctx.strokeStyle = grid
  ctx.fillStyle = text
  ctx.font = '11px ' + palette.font
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.globalAlpha = 1
  radii.forEach((range) => {
    const ring = (range / maxRange) * radius
    ctx.beginPath()
    ctx.arc(x, y, ring, 0, 2 * Math.PI)
    ctx.stroke()
    if (!compact) ctx.fillText(String(range), x + ring - 3, y + 8)
  })

  const { scan, spec } = data
  const first = -Math.PI / 2 - spec.angleEndDeg * RAD_PER_DEG
  const last = -Math.PI / 2 - spec.angleStartDeg * RAD_PER_DEG
  ctx.strokeStyle = observed
  ctx.globalAlpha = 0.44
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.arc(x, y, radius, first, last)
  ctx.closePath()
  ctx.stroke()

  ctx.fillStyle = observed
  const samples = Math.max(1, spec.rays - 1)
  for (const border of [true, false]) {
    ctx.globalAlpha = border ? 0.25 : 0.95
    ctx.beginPath()
    scan.rangesM.forEach((range, index) => {
      if (!Number.isFinite(range) || range < 0 || range >= maxRange !== border) return
      const angle = spec.angleStartDeg + (index / samples) * (spec.angleEndDeg - spec.angleStartDeg)
      const p = polarPoint(range, angle, maxRange, radius, x, y)
      const dotRadius = border ? 0.65 : 1.25
      ctx.moveTo(p.x + dotRadius, p.y)
      ctx.arc(p.x, p.y, dotRadius, 0, 2 * Math.PI)
    })
    ctx.fill()
  }

  if (scan.frontRangeM != null && Number.isFinite(scan.frontRangeM)) {
    const frontRadius = Math.max(1, (Math.min(scan.frontRangeM, maxRange) * radius) / maxRange)
    ctx.globalAlpha = 0.92
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.arc(x, y, frontRadius, -Math.PI / 2 - 0.15, -Math.PI / 2 + 0.15)
    ctx.stroke()
  }

  ctx.globalAlpha = 1
  ctx.fillStyle = text
  ctx.beginPath()
  ctx.moveTo(x, y - 6)
  ctx.lineTo(x + 4, y + 4)
  ctx.lineTo(x - 4, y + 4)
  ctx.closePath()
  ctx.fill()
}

export function LidarPolar({ scan, lidarSpec, compact = false }: LidarPolarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const palette = useRef<ReturnType<typeof lidarPalette> | null>(null)
  const { resolved } = useAppearance()
  const [size, setSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const measure = () => {
      const { width, height } = canvas.getBoundingClientRect()
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (canvas) palette.current = lidarPalette(canvas)
  }, [resolved])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (canvas && palette.current) {
      drawPlot(canvas, size.width, size.height, canPlot(scan, lidarSpec), palette.current, compact)
    }
  }, [scan, lidarSpec, size, resolved, compact])

  const displayed = canPlot(scan, lidarSpec)
  const dropped = scan?.valid === false
  const label = displayed
    ? 'Scan valid'
    : dropped
      ? 'NO SCAN'
      : scan === null
        ? 'Awaiting scan'
        : !lidarSpec
          ? 'Calibration unavailable'
          : 'Scan unavailable'
  const plotLabel = displayed
    ? `LiDAR polar scan: ${displayed.spec.rays} rays, ${displayed.spec.maxRangeM} metre range, rover front up`
    : `LiDAR polar scan: ${label}`

  return (
    <figure className={'sensor-widget lidar-polar' + (compact ? ' lidar-polar--compact' : '')}>
      <figcaption className="sensor-widget__title">
        {compact ? 'LiDAR' : 'LiDAR polar'}
        {!compact && (
          <span
            className="sensor-widget__status"
            data-state={displayed ? 'good' : dropped ? 'warn' : 'quiet'}
          >
            {label}
          </span>
        )}
      </figcaption>
      <div className="lidar-polar__plot" role="img" aria-label={plotLabel}>
        <canvas ref={canvasRef} aria-hidden="true" />
        {!displayed && (
          <span
            aria-hidden="true"
            className="lidar-polar__empty"
            data-state={dropped ? 'warn' : 'quiet'}
          >
            <ScanLine aria-hidden="true" strokeWidth={1.75} />
            {compact ? label : dropped ? 'NO SCAN' : 'No returns to display'}
          </span>
        )}
      </div>
      {compact ? (
        displayed && (
          <p className="lidar-polar__summary">
            <span>Front</span>{' '}
            <strong>{formatMeasurement(displayed.scan.frontRangeM, 2, 'm')}</strong>
          </p>
        )
      ) : (
        <dl className="lidar-polar__readings">
          <div>
            <dt>Front clearance</dt>
            <dd>{formatMeasurement(displayed?.scan.frontRangeM, 2, 'm')}</dd>
          </div>
          <div>
            <dt>Nearest return</dt>
            <dd>{formatMeasurement(displayed?.scan.minRangeM, 2, 'm')}</dd>
          </div>
          <div>
            <dt>Scan drops</dt>
            <dd>{scan?.drops ?? '—'}</dd>
          </div>
        </dl>
      )}
    </figure>
  )
}
