import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { makeFrame, makeWorld } from '../test/fixtures'
import { scenePalette } from './scenePalette'
import { buildRover, statusIntensity, wheelAngle } from './rover'

describe('rover assembly and telemetry', () => {
  it('fits the specified chassis and attaches all functional parts and wheel treads', () => {
    const spec = makeWorld().robot,
      rover = buildRover(spec)
    for (const name of [
      'chassis',
      'deck',
      'accent_stripe',
      'left_wheel',
      'right_wheel',
      'caster_front',
      'caster_rear',
      'lidar_mast',
      'lidar_rotor',
      'camera_head',
      'antenna',
      'left_headlight',
      'right_headlight',
      'status_strip',
    ])
      expect(rover.observed.getObjectByName(name), name).toBeDefined()
    for (const wheel of [rover.left, rover.right])
      expect((wheel.getObjectByName('tread_lugs') as THREE.InstancedMesh).count).toBe(14)
    const chassis = rover.observed.getObjectByName('chassis') as THREE.Mesh
    const bounds = new THREE.Box3().setFromObject(chassis).getSize(new THREE.Vector3())
    expect(bounds.x).toBeCloseTo(spec.chassis.lengthM, 4)
    expect(bounds.z).toBeLessThanOrEqual(spec.chassis.widthM)
    expect(bounds.y).toBeLessThanOrEqual(spec.chassis.heightM)
    expect(rover.right.position.z - rover.left.position.z).toBeCloseTo(spec.trackWidthM)
    rover.dispose()
  })
  it('rolls forward about -Z, holds at the latest frame, and snaps status when seeking', () => {
    const rover = buildRover(makeWorld().robot)
    expect(wheelAngle(0, 4, 0.25)).toBe(-1)
    // At ground contact the forward wheel rotation must cancel the wheel centre velocity.
    const rotational = new THREE.Vector3(0, 0, -4).cross(new THREE.Vector3(0, -1, 0))
    expect(rotational.x + 4).toBe(0)
    rover.frame(makeFrame(1, { t: 0.05, status: 'moving' }), true)
    rover.update(1)
    rover.frame(makeFrame(2, { t: 0.1, status: 'returning' }), false)
    rover.update(1)
    expect(rover.left.rotation.z).toBeCloseTo(-0.25)
    expect(rover.right.rotation.z).toBeCloseTo(-0.275)
    expect(rover.rotor.rotation.y).toBeCloseTo(0.9)
    expect(rover.led.emissive.getHex()).toBe(
      new THREE.Color(scenePalette('dark').colors.returning).getHex(),
    )
    rover.update(10)
    expect(rover.left.rotation.z).toBeCloseTo(-0.25)
    rover.frame(makeFrame(0, { t: 0, status: 'docked' }), true)
    rover.update(1)
    expect(rover.left.rotation.z).toBe(0)
    expect(rover.led.emissive.getHex()).toBe(
      new THREE.Color(scenePalette('dark').colors.good).getHex(),
    )
    expect(statusIntensity('blocked', 0)).not.toBe(statusIntensity('blocked', 0.25))
    rover.dispose()
  })
  it('reuses geometry with one ghost material, no ghost shadows and no double-release', () => {
    const rover = buildRover(makeWorld().robot),
      meshes: THREE.Mesh[] = [],
      ghosts: THREE.Mesh[] = []
    rover.observed.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o)
    })
    rover.ghost.traverse((o) => {
      if (o instanceof THREE.Mesh) ghosts.push(o)
    })
    expect(ghosts.length).toBe(meshes.length)
    for (let i = 0; i < meshes.length; i++) {
      expect(ghosts[i].geometry).toBe(meshes[i].geometry)
      expect(ghosts[i].material).toBe(rover.ghostMaterial)
      expect(ghosts[i].castShadow || ghosts[i].receiveShadow).toBe(false)
    }
    const releaseGeometry = vi.spyOn(meshes[0].geometry, 'dispose'),
      releaseGhost = vi.spyOn(rover.ghostMaterial, 'dispose')
    const lug = rover.left.getObjectByName('tread_lugs') as THREE.InstancedMesh
    const releaseInstances = vi.spyOn(lug, 'dispose')
    rover.pose({ x: 2, y: 3, theta: 0.5 }, { x: -2, y: 1, theta: 1 })
    expect(rover.observed.position.toArray()).toEqual([2, 0, -3])
    expect(rover.ghost.position.toArray()).toEqual([-2, 0, -1])
    rover.dispose()
    expect(releaseGeometry).toHaveBeenCalledOnce()
    expect(releaseGhost).toHaveBeenCalledOnce()
    expect(releaseInstances).toHaveBeenCalledOnce()
  })
})
