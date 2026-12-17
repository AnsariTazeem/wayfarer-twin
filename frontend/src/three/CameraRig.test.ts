import { PerspectiveCamera, Vector3 } from 'three'
import { expect, it, vi } from 'vitest'

import { CameraRig } from './CameraRig'

it('keeps the viewing angle on mouse and touch drags while preserving pan and zoom', () => {
  const canvas = document.createElement('canvas')
  canvas.setPointerCapture = vi.fn()
  canvas.releasePointerCapture = vi.fn()
  Object.defineProperty(canvas, 'clientHeight', { value: 400 })
  const camera = new PerspectiveCamera(40, 1.5)
  const rig = new CameraRig(camera, canvas)
  try {
    const direction = () => camera.getWorldDirection(new Vector3())
    const initialDirection = direction()
    const initialPosition = camera.position.clone()
    const drag = (pointerType: string, button = 0) => {
      const pointer = (name: string, clientX: number, clientY: number) =>
        new PointerEvent(name, { pointerId: 1, pointerType, button, clientX, clientY })
      canvas.dispatchEvent(pointer('pointerdown', 100, 100))
      document.dispatchEvent(pointer('pointermove', 170, 145))
      document.dispatchEvent(pointer('pointerup', 170, 145))
      rig.tick(1 / 60, null)
    }
    drag('mouse')
    drag('touch')
    expect(rig.preset).toBe('overview')
    expect(camera.position.distanceTo(initialPosition)).toBeLessThan(1e-8)

    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }))
    expect(rig.preset).toBe('free')
    expect(camera.position.distanceTo(initialPosition)).toBeGreaterThan(0.01)
    expect(direction().distanceTo(initialDirection)).toBeLessThan(1e-8)

    const zoomedPosition = camera.position.clone()
    drag('mouse', 2)
    expect(camera.position.distanceTo(zoomedPosition)).toBeGreaterThan(0.01)
    expect(direction().distanceTo(initialDirection)).toBeLessThan(1e-8)
  } finally {
    rig.dispose()
  }
})
