import { fireEvent, render, screen } from '@testing-library/react'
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
  expect(screen.queryByRole('group', { name: 'Camera view' })).not.toBeInTheDocument()
  expect(screen.queryByRole('group', { name: 'Scene layers' })).not.toBeInTheDocument()
  expect(screen.queryByRole('radio', { name: /^Plan$/ })).not.toBeInTheDocument()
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
