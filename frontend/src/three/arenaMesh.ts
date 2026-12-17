import * as THREE from 'three'

import { toThreeXZ } from '../lib/pose'
import type { BoxObstacle, CylinderObstacle, WorldSnapshot } from '../types/generated'
import { scenePalette, type SceneColors, type ScenePalette } from './scenePalette'
import { crateTexture, floorTexture, waypointTexture } from './arenaTextures'

const TAU = 2 * Math.PI
export const worldYaw = (degrees: number) => THREE.MathUtils.degToRad(degrees)

export function disposeTree(group: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>(),
    materials = new Set<THREE.Material>(),
    textures = new Set<THREE.Texture>()
  group.traverse((node) => {
    if (node instanceof THREE.InstancedMesh) node.dispose()
    const obj = node as THREE.Mesh
    // Sprite.geometry is shared by all THREE.Sprite instances.
    if (obj.geometry && !(node instanceof THREE.Sprite)) geometries.add(obj.geometry)
    for (const mat of obj.material
      ? Array.isArray(obj.material)
        ? obj.material
        : [obj.material]
      : []) {
      materials.add(mat)
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) textures.add(v)
    }
  })
  geometries.forEach((g) => g.dispose())
  materials.forEach((m) => m.dispose())
  textures.forEach((t) => t.dispose())
  group.clear()
}

function box(
  width: number,
  height: number,
  depth: number,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material)
  m.castShadow = m.receiveShadow = true
  m.position.set(x, y, z)
  return m
}
function flatRing(
  x: number,
  z: number,
  inner: number,
  outer: number,
  color: THREE.ColorRepresentation,
  y = 0.018,
) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(inner, outer, 48),
    new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, toneMapped: false }),
  )
  ring.position.set(x, y, z)
  ring.rotation.x = -Math.PI / 2
  return ring
}

function outline(halfW: number, halfD: number, color: THREE.ColorRepresentation, y: number) {
  return new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-halfW, y, -halfD),
      new THREE.Vector3(halfW, y, -halfD),
      new THREE.Vector3(halfW, y, halfD),
      new THREE.Vector3(-halfW, y, halfD),
    ]),
    new THREE.LineBasicMaterial({ color, toneMapped: false }),
  )
}

interface ObstacleMaterials {
  crate: THREE.Material
  metal: THREE.Material
  hoops: THREE.Material
  pallet: THREE.Material
}
function addObstacle(o: BoxObstacle | CylinderObstacle, mats: ObstacleMaterials) {
  const group = new THREE.Group(),
    { x, z } = toThreeXZ(o.x, o.y)
  group.name = 'obstacle:' + o.id
  group.position.set(x, 0, z)
  const h = o.heightM
  if (o.kind === 'box') {
    group.rotation.y = worldYaw(o.rotationDeg)
    if (o.id.startsWith('pallet')) {
      const plankHeight = h * 0.45,
        plankWidth = (o.widthM / 5) * 0.8
      for (let n = 0; n < 5; n++)
        group.add(
          box(
            plankWidth,
            plankHeight,
            o.depthM,
            mats.pallet,
            (o.widthM * (n - 2)) / 5,
            h - plankHeight / 2,
          ),
        )
      for (const dz of [-0.33, 0.33])
        group.add(
          box(
            o.widthM,
            h - plankHeight,
            o.depthM * 0.15,
            mats.pallet,
            0,
            (h - plankHeight) / 2,
            o.depthM * dz,
          ),
        )
    } else if (o.id === 'crate-stack') {
      group.add(box(o.widthM, h * 0.48, o.depthM, mats.crate, 0, h * 0.24))
      group.add(box(o.widthM * 0.91, h * 0.51, o.depthM * 0.88, mats.crate, 0, h * 0.745))
    } else group.add(box(o.widthM, h, o.depthM, mats.crate, 0, h / 2))
  } else {
    const isPillar = o.id.includes('pillar')
    const body = new THREE.Mesh(new THREE.CylinderGeometry(o.radiusM, o.radiusM, h, 24), mats.metal)
    body.position.y = h / 2
    body.castShadow = body.receiveShadow = true
    group.add(body)
    for (const y of isPillar ? [h * 0.22, h * 0.78] : [h * 0.16, h * 0.79]) {
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(o.radiusM * 1.012, o.radiusM * 1.012, h * 0.045, 24),
        mats.hoops,
      )
      band.position.y = y
      group.add(band)
    }
  }
  return group
}

export function buildArena(world: WorldSnapshot, anisotropy = 1, initial = scenePalette('dark')) {
  const group = new THREE.Group(),
    labels = new THREE.Group(),
    route = new THREE.Group(),
    dynamic = new Map<string, THREE.Group>()
  const { arena, dock } = world
  const painters: ((palette: ScenePalette) => void)[] = []
  const bind = (color: THREE.Color, role: keyof SceneColors) => {
    color.set(initial.colors[role])
    painters.push(({ colors }) => {
      color.set(colors[role])
    })
  }
  group.name = 'Arena'
  labels.name = 'Waypoint labels'
  route.name = 'Planned route'
  const floorMap = floorTexture(arena.widthM, arena.depthM, anisotropy, initial)
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(arena.widthM, arena.depthM),
    new THREE.MeshStandardMaterial({
      color: floorMap ? 0xffffff : initial.colors.floor,
      map: floorMap,
      roughness: 0.84,
      metalness: 0.1,
    }),
  )
  if (floorMap) {
    painters.push((palette) => {
      floorTexture(arena.widthM, arena.depthM, anisotropy, palette, floorMap)
    })
  } else bind(floor.material.color, 'floor')
  floor.name = 'Arena floor'
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  group.add(floor)
  const boundary = outline(arena.innerWidthM / 2, arena.innerDepthM / 2, initial.colors.edge, 0.012)
  bind(boundary.material.color, 'edge')
  group.add(boundary)
  const wall = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.22 })
  const trim = new THREE.MeshStandardMaterial({
    roughness: 0.62,
  })
  bind(wall.color, 'wall')
  bind(trim.color, 'trim')
  const { wallHeightM: h, wallThicknessM: t, widthM: w, depthM: d } = arena
  for (const [ww, dd, x, z] of [
    [w, t, 0, -(d - t) / 2],
    [w, t, 0, (d - t) / 2],
    [t, d - t * 2, -(w - t) / 2, 0],
    [t, d - t * 2, (w - t) / 2, 0],
  ]) {
    group.add(box(ww, h, dd, wall, x, h / 2, z), box(ww, 0.025, dd, trim, x, h + 0.012, z))
  }
  // Allocate a material only when a world object actually uses it.
  const materials: Partial<ObstacleMaterials> = {}
  const mats: ObstacleMaterials = {
    get crate() {
      return (materials.crate ??= new THREE.MeshStandardMaterial({
        color: 0xbba987,
        map: crateTexture(),
        roughness: 0.84,
      }))
    },
    get pallet() {
      return (materials.pallet ??= new THREE.MeshStandardMaterial({
        color: 0xa58561,
        roughness: 0.87,
      }))
    },
    get metal() {
      return (materials.metal ??= new THREE.MeshStandardMaterial({
        color: 0x677e88,
        metalness: 0.6,
        roughness: 0.38,
      }))
    },
    get hoops() {
      return (materials.hoops ??= new THREE.MeshStandardMaterial({
        color: 0xd6b174,
        metalness: 0.5,
        roughness: 0.48,
      }))
    },
  }
  for (const o of world.obstacles) group.add(addObstacle(o, mats))
  for (const o of world.features.dynamicObstacles) {
    const mesh = addObstacle(o, mats)
    mesh.visible = false
    mesh.scale.setScalar(0.001)
    dynamic.set(o.id, mesh)
    group.add(mesh)
  }
  const dockPt = toThreeXZ(dock.x, dock.y),
    dockGroup = new THREE.Group()
  dockGroup.position.set(dockPt.x, 0, dockPt.z)
  dockGroup.name = 'Dock'
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(dock.radiusM, dock.radiusM, 0.035, 48),
    new THREE.MeshStandardMaterial({ metalness: 0.5, roughness: 0.4 }),
  )
  pad.position.y = 0.018
  bind(pad.material.color, 'dock')
  const rim = flatRing(
    0,
    0,
    dock.radiusM * 0.81,
    dock.radiusM * 0.95,
    initial.colors.dockRing,
    0.038,
  )
  bind(rim.material.color, 'dockRing')
  dockGroup.add(pad, rim)
  group.add(dockGroup)
  for (const waypoint of world.waypoints.filter((p) => p.kind === 'waypoint')) {
    const { x, z } = toThreeXZ(waypoint.x, waypoint.y)
    const ring = flatRing(x, z, 0.075, 0.11, initial.colors.marker)
    bind(ring.material.color, 'marker')
    group.add(ring)
    const text = String(waypoint.index)
    const map = waypointTexture(text, initial)
    if (map)
      painters.push((palette) => {
        waypointTexture(text, palette, map)
      })
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map,
        toneMapped: false,
        transparent: true,
        depthWrite: false,
      }),
    )
    sprite.name = 'Waypoint ' + waypoint.index
    sprite.scale.set(0.3, 0.3, 1)
    sprite.position.set(x, 0.3, z)
    labels.add(sprite)
  }
  const byIndex = new Map(world.waypoints.map((p) => [p.index, p]))
  const routePoints = world.routeOrder.flatMap((i) => {
    const p = byIndex.get(i)
    return p ? [new THREE.Vector3(p.x, 0.015, -p.y)] : []
  })
  if (routePoints.length > 1) {
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(routePoints),
      new THREE.LineDashedMaterial({ toneMapped: false, dashSize: 0.14, gapSize: 0.11 }),
    )
    bind(line.material.color, 'route')
    line.computeLineDistances()
    route.add(line)
  }
  group.add(labels, route)
  const patch = world.features.slipPatch
  const clock = { value: 0 }
  if (patch) {
    const pw = patch.xMax - patch.xMin,
      pd = patch.yMax - patch.yMin
    const material = new THREE.ShaderMaterial({
      uniforms: { uTime: clock, tint: { value: new THREE.Color(initial.colors.wet) } },
      transparent: true,
      depthWrite: false,
      vertexShader:
        'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader: `
        uniform float uTime;
        uniform vec3 tint;
        varying vec2 vUv;
        void main() {
          float wave = sin(38.0 * length(vUv - vec2(0.32, 0.62)) - uTime * 1.8);
          gl_FragColor = vec4(tint, 0.24 + 0.08 * wave);
          #include <colorspace_fragment>
        }
      `,
    })
    bind(material.uniforms.tint.value, 'wet')
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, pd), material)
    mesh.rotation.x = -TAU / 4
    mesh.position.set((patch.xMin + patch.xMax) / 2, 0.019, -(patch.yMin + patch.yMax) / 2)
    mesh.name = 'Wet floor'
    const border = outline(pw / 2, pd / 2, initial.colors.warning, 0.021)
    bind(border.material.color, 'warning')
    border.position.set(mesh.position.x, 0, mesh.position.z)
    group.add(mesh, border)
  }
  let active = new Set<string>()
  return {
    group,
    labels,
    route,
    dynamic,
    setPalette(palette: ScenePalette) {
      for (const paint of painters) paint(palette)
    },
    setLayer(layer: 'labels' | 'route', visible: boolean) {
      ;(layer === 'labels' ? labels : route).visible = visible
    },
    setActive(ids: readonly string[], snap = false) {
      active = new Set(ids)
      if (snap) {
        for (const [id, obj] of dynamic) {
          const visible = active.has(id)
          obj.scale.setScalar(visible ? 1 : 0.001)
          obj.visible = visible
        }
      }
    },
    update(dt: number) {
      clock.value += dt
      for (const [id, obj] of dynamic) {
        const target = active.has(id) ? 1 : 0.001
        const scale = THREE.MathUtils.lerp(obj.scale.x, target, 1 - Math.exp(-dt / 0.12))
        obj.scale.setScalar(scale)
        obj.visible = scale > 0.02
      }
    },
    dispose() {
      painters.length = 0
      disposeTree(group)
    },
  }
}
export type ArenaScene = ReturnType<typeof buildArena>
