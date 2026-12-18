import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

import { toThreeXZ } from '../lib/pose'
import { makeWorld } from '../test/fixtures'
import { buildArena, worldYaw } from './arenaMesh'

describe('world mapping and arena features', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  })
  afterEach(() => vi.restoreAllMocks())
  it('preserves a counterclockwise floor rotation about +Y', () => {
    const { x, z } = toThreeXZ(2, -3)
    expect([x, z]).toEqual([2, 3])
    const v = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), worldYaw(90))
    expect(v.x).toBeCloseTo(0)
    expect(v.z).toBeCloseTo(-1)
  })
  it('shows only the features of the loaded world and lays out its route', () => {
    const world = makeWorld()
    world.obstacles = [
      {
        kind: 'cylinder',
        id: 'support-pillar',
        radiusM: 0.4,
        heightM: 1,
        x: 1,
        y: 2,
        mobile: false,
      },
    ]
    const arena = buildArena(world)
    const pillar = arena.group.getObjectByName('obstacle:support-pillar')
    expect(pillar?.position.toArray()).toEqual([1, 0, -2])
    expect(arena.group.getObjectByName('Wet floor')).toBeUndefined()
    expect(arena.labels.getObjectByName('Waypoint 1')).toBeTruthy()
    expect(arena.route.children).toHaveLength(1)
    arena.setLayer('labels', false)
    expect(arena.labels.visible).toBe(false)
    expect(arena.route.visible).toBe(true)
    arena.setLayer('route', false)
    expect(arena.route.visible).toBe(false)
    arena.dispose()
  })
  it('extends the visible ground beyond the simulation area without enclosing the mission', () => {
    const world = makeWorld()
    const { widthM, depthM, wallHeightM } = world.arena
    const arena = buildArena(world)
    try {
      arena.group.updateMatrixWorld(true)
      const floor = arena.group.getObjectByName('Arena floor')!
      const outside = new THREE.Raycaster(
        new THREE.Vector3(widthM, 3, depthM),
        new THREE.Vector3(0, -1, 0),
      )
      expect(outside.intersectObject(floor, false).length).toBeGreaterThan(0)

      // No visible side wall should intercept a ray crossing the mission perimeter.
      const side = new THREE.Raycaster(
        new THREE.Vector3(widthM, wallHeightM / 2, 0),
        new THREE.Vector3(-1, 0, 0),
        0,
        widthM / 2 + world.arena.wallThicknessM,
      )
      const meshes: THREE.Mesh[] = []
      arena.group.traverse((object) => {
        if (object instanceof THREE.Mesh) meshes.push(object)
      })
      expect(side.intersectObjects(meshes, false)).toHaveLength(0)
      expect(arena.group.children.some((node) => node instanceof THREE.LineLoop)).toBe(false)

      const dock = arena.group.getObjectByName('Dock')!
      expect(dock.position.toArray()).toEqual([world.dock.x, 0, -world.dock.y])
      const route = arena.route.children[0] as THREE.Line
      const positions = route.geometry.getAttribute('position')
      expect(positions.count).toBe(world.routeOrder.length)
      for (const [i, index] of world.routeOrder.entries()) {
        const waypoint = world.waypoints.find((point) => point.index === index)!
        expect(positions.getX(i)).toBeCloseTo(waypoint.x)
        expect(positions.getZ(i)).toBeCloseTo(-waypoint.y)
      }
    } finally {
      arena.dispose()
    }
  })

  it('gates a scenario obstacle on telemetry and includes the bounded spill when present', () => {
    const w = makeWorld()
    w.features = {
      dynamicObstacles: [
        {
          kind: 'box',
          id: 'fallen-crate',
          x: 0.75,
          y: -3,
          widthM: 0.55,
          depthM: 0.55,
          rotationDeg: 25,
          heightM: 0.5,
          mobile: true,
        },
      ],
      slipPatch: {
        id: 'spill',
        xMin: 0,
        xMax: 2.5,
        yMin: 1.45,
        yMax: 2.95,
        traction: 0.55,
        yawDisturbance: 0.9,
      },
    }
    const arena = buildArena(w)
    expect(arena.group.getObjectByName('Wet floor')?.position.toArray()).toEqual([
      1.25, 0.019, -2.2,
    ])
    const crate = arena.dynamic.get('fallen-crate')!
    expect(crate.visible).toBe(false)
    arena.setActive(['fallen-crate'])
    arena.update(0.1)
    expect(crate.visible).toBe(true)
    expect(crate.scale.x).toBeGreaterThan(0.1)
    arena.setActive([])
    for (let i = 0; i < 18; i++) arena.update(0.1)
    expect(crate.visible).toBe(false)
    arena.dispose()
  })
})
