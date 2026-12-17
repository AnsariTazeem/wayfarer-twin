import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { makeFrame, makeWorld } from '../../test/fixtures'
import { setAppearancePreference } from '../../theme/appearance'
import { LidarPolar } from './LidarPolar'
import { polarPoint } from './sensorMath'

const paint = {
  strokeStyle: '',
  arc: vi.fn(),
  beginPath: vi.fn(),
  clearRect: vi.fn(),
  closePath: vi.fn(),
  fill: vi.fn(),
  fillText: vi.fn(),
  lineTo: vi.fn(),
  moveTo: vi.fn(),
  setTransform: vi.fn(),
  stroke: vi.fn(),
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 160, 160),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    paint as unknown as CanvasRenderingContext2D,
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('projects forward up and positive rover bearings left, matching the 3D scan', () => {
  expect(polarPoint(6.5, 0, 6.5, 50, 60, 60)).toEqual({ x: 60, y: 10 })
  expect(polarPoint(6.5, 90, 6.5, 50, 60, 60)).toEqual({ x: 10, y: 60 })
  expect(polarPoint(6.5, -90, 6.5, 50, 60, 60)).toEqual({ x: 110, y: 60 })
  expect(polarPoint(8, 0, 6.5, 50, 60, 60)).toEqual({ x: 60, y: 10 })
})

it('draws a full calibrated scan, clears visible returns on invalid input, and recovers', () => {
  const lidarSpec = makeWorld().lidarSpec
  const scan = {
    ...makeFrame(10).sensors.lidar,
    frontRangeM: 1.4,
    minRangeM: 1.2,
    rangesM: Array.from({ length: 240 }, (_, index) => (index % 3 === 0 ? 2.4 : 6.5)),
  }
  const view = render(<LidarPolar scan={scan} lidarSpec={lidarSpec} />)
  expect(screen.getByRole('img', { name: /240 rays.*6.5 metre/ })).toBeInTheDocument()
  expect(screen.getByText('1.40 m')).toBeInTheDocument()
  expect(screen.getByText('1.20 m')).toBeInTheDocument()
  expect(paint.fill).toHaveBeenCalled()
  const drawsBeforeDrop = paint.fill.mock.calls.length
  const clearsBeforeDrop = paint.clearRect.mock.calls.length

  view.rerender(
    <LidarPolar
      scan={{ valid: false, rangesM: [], minRangeM: null, frontRangeM: null, drops: 2 }}
      lidarSpec={lidarSpec}
    />,
  )

  expect(screen.getByRole('img', { name: /NO SCAN/ })).toBeInTheDocument()
  expect(screen.queryByText('1.40 m')).not.toBeInTheDocument()
  expect(screen.queryByText('1.20 m')).not.toBeInTheDocument()
  expect(within(screen.getByText('Scan drops').parentElement!).getByText('2')).toBeInTheDocument()
  expect(paint.clearRect.mock.calls.length).toBeGreaterThan(clearsBeforeDrop)
  expect(paint.fill.mock.calls).toHaveLength(drawsBeforeDrop)

  view.rerender(<LidarPolar scan={{ ...scan, drops: 2 }} lidarSpec={lidarSpec} />)
  expect(screen.getByText('Scan valid')).toBeInTheDocument()
  expect(paint.fill.mock.calls.length).toBeGreaterThan(drawsBeforeDrop)
})

it('repaints the same scan with the track ink, but never draws returns for a missing scan', () => {
  setAppearancePreference('dark')
  const lidarSpec = makeWorld().lidarSpec
  const scan = {
    ...makeFrame(0).sensors.lidar,
    valid: true,
    rangesM: Array(lidarSpec.rays).fill(2),
  }
  const view = render(<LidarPolar scan={scan} lidarSpec={lidarSpec} />)
  const canvas = view.container.querySelector('canvas')!
  canvas.style.setProperty('--track-observed', '#006577')
  const previous = paint.clearRect.mock.calls.length
  act(() => setAppearancePreference('light'))
  expect(paint.clearRect.mock.calls.length).toBeGreaterThan(previous)
  expect(paint.strokeStyle).toBe('#006577')
  expect(view.container.querySelector('canvas')).toBe(canvas)
  view.rerender(<LidarPolar scan={null} lidarSpec={lidarSpec} />)
  const drawn = paint.fill.mock.calls.length
  act(() => setAppearancePreference('dark'))
  expect(paint.fill.mock.calls).toHaveLength(drawn)
  expect(screen.getByRole('img', { name: /Awaiting scan/ })).toBeInTheDocument()
  act(() => setAppearancePreference('system'))
})

it('reserves an empty state before telemetry arrives or if the scan has no calibration', () => {
  const view = render(<LidarPolar scan={null} lidarSpec={null} />)
  expect(screen.getByText('Awaiting scan')).toBeInTheDocument()
  expect(screen.getByRole('img', { name: /Awaiting scan/ })).toBeInTheDocument()
  view.rerender(<LidarPolar scan={makeFrame(0).sensors.lidar} lidarSpec={null} />)
  expect(screen.getByRole('img', { name: /Calibration unavailable/ })).toBeInTheDocument()
  expect(paint.fill).not.toHaveBeenCalled()
})
