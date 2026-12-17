import { PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { makeWorld } from '../test/fixtures'
import { CAMERAS, CAMERA_TWEEN_SECONDS, cameraEase, chaseBlend, chasePose } from './cameraPresets'
import { CameraRig } from './CameraRig'

const rover = { x: 1, y: 2, theta: Math.PI / 2 }

function mountRig() {
  const camera = new PerspectiveCamera(42, 16 / 9, 0.05, 80)
  const canvas = document.createElement('canvas')
  const changed = vi.fn()
  const rig = new CameraRig(camera, canvas, changed)
  return { camera, canvas, changed, rig }
}

describe('camera views', () => {
  it('uses finite preset geometry without a singular top-down view', () => {
    for (const view of Object.values(CAMERAS)) {
      expect(
        [...Object.values(view.position), ...Object.values(view.target)].every(Number.isFinite),
      ).toBe(true)
    }
    expect(CAMERAS.top.position.y).toBeGreaterThan(10)
    expect(CAMERAS.top.position.z).not.toEqual(CAMERAS.top.target.z)
  })

  it('converts a quarter-turn to -Z and puts the camera 2.7m behind the rover', () => {
    const { position, target } = chasePose(rover)
    expect(position.x).toBeCloseTo(1)
    expect(position.y).toBeCloseTo(1.85)
    expect(position.z).toBeCloseTo(0.7)
    expect(target).toEqual({ x: 1, y: 0.25, z: -2.5 })
    const other = chasePose({ ...rover, theta: 0 }, { position, target })
    expect(other.position).toBe(position)
    expect(other.target).toEqual({ x: 1.5, y: 0.25, z: -2 })
    expect(other.position.x).toBeCloseTo(-1.7)
  })

  it('eases preset changes and keeps the chase filter independent of frame subdivision', () => {
    expect([-2, 0.25, 0.5, 0.75, 2].map(cameraEase)).toEqual([0, 0.0625, 0.5, 0.9375, 1])
    expect(chaseBlend(0)).toBe(0)
    expect(1 - (1 - chaseBlend(0.05)) ** 4).toBeCloseTo(chaseBlend(0.2))
  })
})

describe('CameraRig', () => {
  it('tweens from overview to a finite north-up top view and updates aspect only at nonzero size', () => {
    const { camera, changed, rig } = mountRig()
    try {
      const initial = camera.position.clone()
      rig.resize(0, 400)
      expect(camera.aspect).toBeCloseTo(16 / 9)
      rig.resize(1280, 800)
      expect(camera.aspect).toBeCloseTo(1.6)
      rig.setPreset('top')
      expect(changed).toHaveBeenCalledWith('top')
      expect(camera.position.equals(initial)).toBe(true)
      rig.tick(CAMERA_TWEEN_SECONDS / 2, null)
      expect(camera.position.y).toBeGreaterThan(10.8)
      const halfHeight = camera.position.y
      rig.tick(CAMERA_TWEEN_SECONDS / 2, null)
      expect(camera.position.y).toBeGreaterThan(halfHeight)
      expect(camera.getWorldDirection(new Vector3()).y).toBeLessThan(-0.999)
    } finally {
      rig.dispose()
    }
  })

  it('follows the displayed pose, then frames the dock without leaving Chase', () => {
    const { camera, rig } = mountRig()
    try {
      const world = makeWorld()
      rig.setWorld(world)
      rig.setPreset('chase')
      rig.tick(CAMERA_TWEEN_SECONDS, rover)
      const first = camera.position.clone()
      const next = { ...rover, x: 2 }
      rig.tick(0.04, next)
      expect(camera.position.x).toBeGreaterThan(first.x)
      expect(camera.position.x).toBeLessThan(next.x)
      rig.tick(0, next, { snap: true })
      expect(camera.position.x).toBeCloseTo(next.x)
      rig.tick(0, null, { snap: true })
      expect(camera.position.x).toBeCloseTo(world.dock.x)
      expect(camera.position.z).toBeCloseTo(-world.dock.y + 8)
      expect(rig.preset).toBe('chase')
    } finally {
      rig.dispose()
    }
  })

  it('clamps a chase view to the arena while preserving the viewing angle and offset', () => {
    const { camera, rig } = mountRig()
    try {
      const world = makeWorld()
      rig.setWorld(world)
      rig.setPreset('chase', { snap: true })
      rig.tick(0, { x: 100, y: -100, theta: 0 })
      expect(camera.position.x).toBeCloseTo(world.arena.innerWidthM / 2 - 3.2)
      expect(camera.position.z).toBeCloseTo(world.arena.innerDepthM / 2)
      const direction = camera.getWorldDirection(new Vector3())
      const ideal = new Vector3(3.2, -1.6, 0).normalize()
      expect(direction.dot(ideal)).toBeCloseTo(1)
    } finally {
      rig.dispose()
    }
  })

  it('cancels a managed move on real orbit input and detaches on disposal', () => {
    const { canvas, changed, rig, camera } = mountRig()
    rig.setPreset('top')
    rig.tick(0.1, null)
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, cancelable: true }))
    expect(rig.preset).toBe('free')
    expect(changed.mock.calls).toEqual([['top'], ['free']])
    rig.tick(0.7, null)
    expect(camera.position.y).toBeLessThan(15)
    rig.setPreset('overview')
    const saved = camera.position.clone()
    rig.dispose()
    rig.dispose()
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -80, cancelable: true }))
    rig.tick(1, rover)
    expect(camera.position.equals(saved)).toBe(true)
    expect(rig.preset).toBe('overview')
  })
})
