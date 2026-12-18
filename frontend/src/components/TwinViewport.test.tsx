import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { makeFrame, makePose, makeWorld } from '../test/fixtures'
import { TwinViewport } from './TwinViewport'

const stage = vi.hoisted(() => ({
  support: true,
  broken: false,
  dispose: vi.fn(),
  frame: vi.fn(),
  locate: vi.fn(),
  camera: vi.fn(),
  zoom: vi.fn(),
  pan: vi.fn(),
}))
vi.mock('../three/TwinStage', () => ({
  TwinStage: class {
    static isSupported() {
      return stage.support
    }
    constructor(host: HTMLElement) {
      if (stage.broken) throw new Error('No rendering context')
      this.canvas = document.createElement('canvas')
      host.appendChild(this.canvas)
    }
    canvas: HTMLCanvasElement
    dispose() {
      this.canvas.remove()
      stage.dispose()
    }
    setWorld() {}
    setSpeed() {}
    setLayers() {}
    resumeLive() {}
    setDisplayState = stage.frame
    applyFrame = stage.frame
    applyReplay = stage.frame
    setCamera = stage.camera
    setInspectionZoom = stage.zoom
    panInspection = stage.pan
    setLocatedPose = stage.locate
    prepareReplayTrails() {}
    revealTrails() {}
  },
}))

afterEach(() => {
  stage.support = true
  stage.broken = false
  vi.clearAllMocks()
})

it('reports unavailable WebGL without rendering another arena', async () => {
  stage.support = false
  const { container } = render(<TwinViewport world={makeWorld()} frame={null} speed={1} />)
  expect(await screen.findByRole('status')).toHaveTextContent(
    '3D preview unavailable - WebGL is not enabled in this browser.',
  )
  expect(container.querySelector('canvas, svg')).toBeNull()
  expect(screen.queryByRole('list', { name: 'Path legend' })).not.toBeInTheDocument()
  expect(screen.queryByRole('group', { name: 'Camera view' })).not.toBeInTheDocument()
  expect(screen.queryByRole('group', { name: 'Scene layers' })).not.toBeInTheDocument()
  expect(screen.queryByRole('radio', { name: /^Plan$/ })).not.toBeInTheDocument()
})

it('keeps a single readable path key on the canvas through zoom and fit', () => {
  render(<TwinViewport world={makeWorld()} frame={null} speed={1} />)
  const surface = screen.getByRole('group', { name: 'Arena view' })
  const key = screen.getByRole('list', { name: 'Path legend' })
  expect(key.parentElement).toBe(surface.parentElement)
  expect(
    within(key)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['Observed', 'Ideal reference', 'Wheel odometry'])
  expect(key.querySelector('button, a, [tabindex]')).toBeNull()
  fireEvent.keyDown(surface, { key: 'Enter' })
  expect(key).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
  expect(screen.getByRole('list', { name: 'Path legend' })).toBe(key)
})

it('reports a WebGL startup failure', async () => {
  stage.broken = true
  const { container } = render(<TwinViewport world={makeWorld()} frame={null} speed={1} />)
  expect(await screen.findByRole('status')).toHaveTextContent('WebGL could not start')
  expect(container.querySelector('canvas')).toBeNull()
})

it('highlights only the located sample in the existing 3D viewport', async () => {
  const frame = makeFrame(2, { pose: makePose({ x: 3, y: -2 }) })
  const props = { world: makeWorld(), frame, speed: 1 }
  const { container, rerender } = render(<TwinViewport {...props} />)
  const canvas = container.querySelector('canvas')!
  expect(canvas).toBeVisible()
  expect(screen.queryByText('Located rover pose')).not.toBeInTheDocument()
  const top = screen.getByRole('radio', { name: 'Top-down' })
  fireEvent.click(top)
  expect(stage.camera.mock.lastCall?.[0]).toBe('top')

  rerender(<TwinViewport {...props} locatedFrame={frame} />)
  expect(container.querySelector('canvas')).toBe(canvas)
  expect(stage.locate).toHaveBeenLastCalledWith(frame.pose)
  expect(screen.getByText('Located rover pose')).toBeVisible()
  expect(screen.getByText('X 3.00 m')).toBeVisible()
  expect(screen.getByText('Y -2.00 m')).toBeVisible()
  rerender(<TwinViewport {...props} locatedFrame={{ runId: 'wrong', seq: frame.seq }} />)
  expect(stage.locate).toHaveBeenLastCalledWith(null)
  expect(screen.queryByText('Located rover pose')).not.toBeInTheDocument()

  fireEvent(canvas, new Event('webglcontextlost'))
  expect(await screen.findByRole('status')).toHaveTextContent('the WebGL context was lost')
  expect(container.querySelector('canvas')).toBeNull()
  expect(stage.dispose).toHaveBeenCalledTimes(1)
})

it('inspects about the double-click, pans only while zoomed and resets with either input', () => {
  const { container } = render(<TwinViewport world={makeWorld()} frame={null} speed={1} />)
  const surface = screen.getByRole('group', { name: 'Arena view' })
  const canvas = container.querySelector('canvas')!
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 10, 200, 100))
  const down = () =>
    fireEvent.pointerDown(canvas, {
      pointerId: 2,
      isPrimary: true,
      button: 0,
      clientX: 80,
      clientY: 40,
    })
  const move = () =>
    fireEvent.pointerMove(canvas, { pointerId: 2, isPrimary: true, clientX: 105, clientY: 60 })
  down()
  move()
  expect(stage.pan).not.toHaveBeenCalled()
  fireEvent.doubleClick(canvas, { clientX: 70, clientY: 85 })
  expect(stage.zoom).toHaveBeenLastCalledWith(true, { x: 0.25, y: 0.75 })
  expect(screen.getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-controls', surface.id)
  down()
  move()
  expect(stage.pan).toHaveBeenLastCalledWith(25, 20)
  fireEvent.pointerCancel(canvas, { pointerId: 2 })
  expect(surface).toHaveAttribute('data-inspection', 'zoomed')
  fireEvent.doubleClick(canvas, { clientX: 150, clientY: 35 })
  expect(stage.zoom).toHaveBeenLastCalledWith(false, undefined)
  expect(screen.queryByRole('button', { name: 'Zoom in' })).not.toBeInTheDocument()
  fireEvent.keyDown(surface, { key: ' ' })
  fireEvent.keyDown(surface, { key: 'ArrowRight' })
  expect(stage.pan).toHaveBeenLastCalledWith(-32, 0)
  fireEvent.keyDown(surface, { key: 'Escape' })
  expect(surface).toHaveAttribute('data-inspection', 'fit')
  fireEvent.keyDown(surface, { key: 'Enter' })
  fireEvent.click(screen.getByRole('radio', { name: 'Top-down' }))
  expect(stage.zoom).toHaveBeenLastCalledWith(false, undefined)
  expect(stage.camera.mock.lastCall?.[0]).toBe('top')
  expect(screen.queryByRole('button', { name: 'Fit' })).not.toBeInTheDocument()
})

it('displays only the current frame in the compact scan and keeps overlay actions off the arena surface', () => {
  const action = vi.fn()
  const props = {
    world: makeWorld(),
    speed: 1,
    overlayReadings: <p>Arena readings sample</p>,
    overlayActions: (fitButton: ReactNode) => (
      <>
        {fitButton}
        <button type="button" onClick={action}>
          Start run
        </button>
      </>
    ),
  }
  const first = makeFrame(3)
  first.sensors.lidar.frontRangeM = 1.25
  const { container, rerender } = render(<TwinViewport {...props} frame={first} />)
  const surface = screen.getByRole('group', { name: 'Arena view' })
  const canvas = surface.querySelector('canvas')
  const start = screen.getByRole('button', { name: 'Start run' })
  expect(surface).not.toContainElement(start)
  fireEvent.click(start)
  fireEvent.doubleClick(start)
  expect(action).toHaveBeenCalledTimes(1)
  expect(stage.zoom).not.toHaveBeenCalled()
  expect(container.querySelector('.viewport-overlay-readings')).toHaveTextContent(
    'Arena readings sample',
  )
  fireEvent.keyDown(surface, { key: 'Enter' })
  const fit = screen.getByRole('button', { name: 'Fit' })
  expect(fit.nextElementSibling).toBe(start)
  fireEvent.click(fit)
  expect(surface).toHaveFocus()
  expect(fit).not.toBeInTheDocument()
  const lidar = within(container.querySelector<HTMLElement>('.viewport-lidar')!)
  expect(lidar.getByRole('img', { name: /240 rays.*1\.25 m/ })).toBeVisible()
  expect(lidar.queryByText('LiDAR')).not.toBeInTheDocument()
  expect(lidar.queryByText('Front')).not.toBeInTheDocument()

  const replay = makeFrame(4)
  replay.sensors.lidar.frontRangeM = 3.75
  rerender(<TwinViewport {...props} frame={replay} replay={{ poses: null, seekVersion: 1 }} />)
  expect(lidar.getByRole('img', { name: /3\.75 m/ })).toBeVisible()
  expect(lidar.queryByRole('img', { name: /1\.25 m/ })).not.toBeInTheDocument()
  expect(surface.querySelector('canvas')).toBe(canvas)

  const dropped = makeFrame(5)
  dropped.sensors.lidar.valid = false
  rerender(<TwinViewport {...props} frame={dropped} replay={{ poses: null, seekVersion: 2 }} />)
  expect(lidar.getByRole('img', { name: 'LiDAR polar scan: NO SCAN' })).toBeVisible()
  expect(lidar.queryByRole('img', { name: /3\.75 m/ })).not.toBeInTheDocument()
})

it('supports a deliberate double tap without treating a scroll as a tap or toggling twice', () => {
  const { container } = render(<TwinViewport world={makeWorld()} frame={null} speed={1} />)
  const canvas = container.querySelector<HTMLCanvasElement>('.twin-stage canvas')!
  const surface = screen.getByRole('group', { name: 'Arena view' })
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
  const touch = {
    pointerType: 'touch',
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 50,
    clientY: 60,
  }
  const tap = () => {
    fireEvent.pointerDown(canvas, touch)
    fireEvent.pointerUp(canvas, touch)
  }
  fireEvent.pointerDown(canvas, touch)
  fireEvent.pointerMove(canvas, { ...touch, clientY: 85 })
  fireEvent.pointerCancel(canvas, touch)
  tap()
  expect(stage.zoom).not.toHaveBeenCalled()
  tap()
  expect(stage.zoom).toHaveBeenLastCalledWith(true, { x: 0.25, y: 0.6 })
  fireEvent.doubleClick(canvas, { clientX: 50, clientY: 60 })
  expect(stage.zoom).toHaveBeenCalledTimes(1)
  tap()
  tap()
  expect(stage.zoom).toHaveBeenLastCalledWith(false, undefined)
  expect(screen.queryByRole('button', { name: 'Fit' })).not.toBeInTheDocument()
})

it('ends touch panning when a second finger starts a browser pinch', () => {
  const { container } = render(<TwinViewport world={makeWorld()} frame={null} speed={1} />)
  const canvas = container.querySelector<HTMLCanvasElement>('.twin-stage canvas')!
  const surface = screen.getByRole('group', { name: 'Arena view' })
  fireEvent.keyDown(surface, { key: 'Enter' })
  const touch = {
    pointerType: 'touch',
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 50,
    clientY: 60,
  }
  fireEvent.pointerDown(canvas, touch)
  expect(surface).toHaveAttribute('data-inspection', 'dragging')
  fireEvent.pointerDown(canvas, { ...touch, pointerId: 2, isPrimary: false, clientX: 90 })
  expect(surface).toHaveAttribute('data-inspection', 'zoomed')
  fireEvent.pointerMove(canvas, { ...touch, clientX: 10 })
  fireEvent.pointerUp(canvas, touch)
  expect(stage.pan).not.toHaveBeenCalled()
  expect(stage.zoom).toHaveBeenCalledTimes(1)
})
