import { PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { CameraRig } from './CameraRig'
import { makeWorld } from '../test/fixtures'

function mount(width = 800, height = 600) {
  const camera = new PerspectiveCamera(42, width / height, 0.1, 85)
  const rig = new CameraRig(camera, document.createElement('canvas'))
  rig.setWorld(makeWorld())
  rig.resize(width, height)
  rig.tick(1, null)
  return { camera, rig }
}

describe('fixed studio inspection', () => {
  it.each([
    [320, 390],
    [864, 644],
    [1280, 600],
  ])('fits the full arena at %i × %i without rotating', (width, height) => {
    const { camera } = mount(width, height)
    camera.updateMatrixWorld()
    const facing = camera.getWorldDirection(new Vector3())
    expect(facing.x).toBeGreaterThan(0)
    expect(facing.x).toBeCloseTo(-facing.z)
    expect(facing.y).toBeCloseTo(-0.5)
    const dock = new Vector3(-5.2, 0, 3.1).project(camera)
    expect(dock.y).toBeLessThan(-0.3)
    expect(dock.y).toBeGreaterThan(-0.9)
    for (const x of [-6.3, 6.3]) {
      for (const z of [-3.69, 3.69]) {
        const p = new Vector3(x, 0, z).project(camera)
        expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThanOrEqual(0.931)
        expect(Math.abs(p.z)).toBeLessThan(1)
      }
    }
  })

  it('zooms exactly 2× about the clicked location without changing the world view or preset', () => {
    const { camera, rig } = mount()
    camera.updateMatrixWorld()
    const pose = camera.matrixWorldInverse.clone()
    const original = camera.projectionMatrix.clone()
    const sample = new Vector3(-0.5, 0.5, 0.7).unproject(camera)
    rig.setInspectionZoom(true, { x: 0.25, y: 0.25 })
    rig.tick(1, null)
    expect(camera.projectionMatrix.elements[0]).toBeCloseTo(original.elements[0]! * 2)
    expect(camera.projectionMatrix.elements[5]).toBeCloseTo(original.elements[5]! * 2)
    const samePoint = sample.clone().project(camera)
    expect(samePoint.x).toBeCloseTo(-0.5)
    expect(samePoint.y).toBeCloseTo(0.5)
    camera.updateMatrixWorld()
    expect(camera.matrixWorldInverse.equals(pose)).toBe(true)
    expect(rig.preset).toBe('overview')
  })

  it('pans one screen pixel per drag pixel, clamps to the fit rectangle, and resets exactly', () => {
    const { camera, rig } = mount()
    const original = camera.projectionMatrix.clone()
    rig.panInspection(100, -100)
    expect(camera.projectionMatrix.equals(original)).toBe(true)
    rig.setInspectionZoom(true)
    rig.tick(1, null)
    camera.updateMatrixWorld()
    const p = new Vector3(0, 0, 0).project(camera)
    rig.panInspection(54, -35)
    const q = new Vector3(0, 0, 0).project(camera)
    expect(((q.x - p.x) * 800) / 2).toBeCloseTo(54)
    expect(((q.y - p.y) * -600) / 2).toBeCloseTo(-35)
    rig.panInspection(-1e6, -1e6)
    expect(camera.view).toMatchObject({ offsetX: 400, offsetY: 300, width: 400, height: 300 })
    rig.resize(400, 300)
    expect(camera.view).toMatchObject({ offsetX: 200, offsetY: 150, width: 200, height: 150 })
    rig.setInspectionZoom(false)
    rig.tick(1, null)
    expect(camera.projectionMatrix.equals(original)).toBe(true)
    rig.setInspectionZoom(true)
    rig.tick(1, null)
    expect(camera.view).toMatchObject({ offsetX: 100, offsetY: 75 })
  })
})
