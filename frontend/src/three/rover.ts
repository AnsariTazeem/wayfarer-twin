import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

import type { FrameStatus, Pose, RobotSpec, TelemetryFrame } from '../types/generated'
import { scenePalette, type SceneColors, type ScenePalette } from './scenePalette'
import { disposeTree } from './arenaMesh'

const statusRole = {
  moving: 'observed',
  turning: 'observed',
  blocked: 'warning',
  returning: 'returning',
  docking: 'reference',
  docked: 'good',
  aborted: 'fault',
} satisfies Record<FrameStatus, keyof SceneColors>

export function wheelAngle(start: number, radPerSecond: number, seconds: number) {
  // Local +X points forward. Rolling about -Z cancels the contact patch's forward velocity.
  return start - radPerSecond * seconds
}

export function statusIntensity(status: FrameStatus, time: number) {
  const hz =
    status === 'blocked' || status === 'aborted'
      ? 2
      : status === 'returning' || status === 'docking'
        ? 1
        : 0
  return hz ? 1.1 + 0.45 * Math.cos(Math.PI * 2 * hz * time) : 1.2
}

function metal(color: number, metalness = 0.55, roughness = 0.42) {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness })
}

function piece(
  name: string,
  geo: THREE.BufferGeometry,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
) {
  const obj = new THREE.Mesh(geo, material)
  obj.name = name
  obj.position.set(x, y, z)
  obj.castShadow = obj.receiveShadow = true
  return obj
}

function makeWheel(
  side: 'left' | 'right',
  spec: RobotSpec,
  rubber: THREE.Material,
  aluminium: THREE.Material,
  dark: THREE.Material,
) {
  const group = new THREE.Group(),
    sign = side === 'left' ? -1 : 1
  const r = spec.wheelRadiusM,
    w = spec.wheelWidthM
  group.name = side + '_wheel'
  group.position.set(0, r, (sign * spec.trackWidthM) / 2)
  const tire = piece('tire', new THREE.CylinderGeometry(r * 0.94, r * 0.94, w, 28), rubber)
  tire.rotation.x = Math.PI / 2
  const hub = piece('hub', new THREE.CylinderGeometry(r * 0.55, r * 0.55, w * 1.08, 20), aluminium)
  hub.rotation.x = Math.PI / 2
  const tread = new THREE.InstancedMesh(
    new THREE.BoxGeometry(r * 0.26, r * 0.12, w * 1.02),
    rubber,
    14,
  )
  const dummy = new THREE.Object3D()
  tread.name = 'tread_lugs'
  tread.castShadow = true
  for (let i = 0; i < 14; i++) {
    const theta = (i / 14) * 2 * Math.PI
    dummy.position.set(-Math.sin(theta) * r * 0.94, Math.cos(theta) * r * 0.94, 0)
    dummy.rotation.z = theta
    dummy.updateMatrix()
    tread.setMatrixAt(i, dummy.matrix)
  }
  const bolts = new THREE.InstancedMesh(new THREE.SphereGeometry(r * 0.09, 8, 6), dark, 5)
  bolts.name = 'hub_bolts'
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * 2 * Math.PI
    dummy.position.set(Math.cos(a) * r * 0.34, Math.sin(a) * r * 0.34, sign * w * 0.55)
    dummy.updateMatrix()
    bolts.setMatrixAt(i, dummy.matrix)
  }
  group.add(tire, hub, tread, bolts)
  return group
}

export function buildRover(spec: RobotSpec, initial = scenePalette('dark')) {
  const observed = new THREE.Group()
  observed.name = 'Wayfarer Mk II'
  const aluminium = metal(0xc3d2d4, 0.72, 0.34),
    graphite = metal(0x26313d, 0.44, 0.5),
    rubber = metal(0x17232b, 0.07, 0.84)
  const accent = new THREE.MeshStandardMaterial({
    color: 0x32cbdb,
    emissive: 0x1a8c9c,
    emissiveIntensity: 0.45,
  })
  const led = new THREE.MeshStandardMaterial({
    color: initial.colors.good,
    emissive: initial.colors.good,
    emissiveIntensity: 1.2,
  })
  const lamp = new THREE.MeshBasicMaterial({ color: 0xffefd2, toneMapped: false })
  const { lengthM: l, widthM: w, heightM: h } = spec.chassis
  const chassis = piece(
    'chassis',
    new RoundedBoxGeometry(l, h * 0.58, w * 0.92, 2, 0.026),
    aluminium,
    0,
    h * 0.59,
    0,
  )
  const deck = piece(
    'deck',
    new RoundedBoxGeometry(l * 0.88, h * 0.11, w * 0.82, 2, 0.009),
    graphite,
    0,
    h * 0.945,
    0,
  )
  const stripe = piece(
    'accent_stripe',
    new THREE.BoxGeometry(l * 0.84, h * 0.045, w * 0.94),
    accent,
    0,
    h * 0.76,
    0,
  )
  const left = makeWheel('left', spec, rubber, aluminium, graphite),
    right = makeWheel('right', spec, rubber, aluminium, graphite)
  observed.add(chassis, deck, stripe, left, right)
  for (const [name, sign] of [
    ['front', 1],
    ['rear', -1],
  ] as const) {
    const cr = 0.024
    observed.add(
      piece(
        'caster_' + name,
        new THREE.SphereGeometry(cr, 12, 8),
        aluminium,
        sign * l * 0.37,
        cr,
        0,
      ),
    )
  }
  const sensorHeight = spec.lidarMount.heightM,
    mastHeight = Math.max(0.014, sensorHeight - h - 0.026)
  observed.add(
    piece(
      'lidar_mast',
      new THREE.CylinderGeometry(0.019, 0.024, mastHeight, 16),
      graphite,
      spec.lidarMount.forwardM,
      h + mastHeight / 2,
    ),
  )
  const rotor = new THREE.Group()
  rotor.name = 'lidar_rotor'
  rotor.position.set(spec.lidarMount.forwardM, sensorHeight, 0)
  rotor.add(piece('scanner', new THREE.CylinderGeometry(0.048, 0.052, 0.046, 24), graphite))
  rotor.add(
    piece('scanner_band', new THREE.CylinderGeometry(0.051, 0.051, 0.007, 24), accent, 0, 0.003),
  )
  rotor.add(
    piece('scan_window', new THREE.BoxGeometry(0.012, 0.018, 0.031), rubber, 0.047, 0.011, 0),
  )
  observed.add(rotor)
  observed.add(
    piece(
      'camera_head',
      new RoundedBoxGeometry(l * 0.1, h * 0.19, w * 0.25, 1, 0.005),
      graphite,
      l * 0.42,
      h * 0.9,
      0,
    ),
  )
  const lens = piece(
    'camera_lens',
    new THREE.CylinderGeometry(0.012, 0.012, 0.009, 12),
    accent,
    l * 0.473,
    h * 0.9,
    0,
  )
  lens.rotation.z = -Math.PI / 2
  observed.add(lens)
  const antenna = piece(
    'antenna',
    new THREE.CylinderGeometry(0.002, 0.003, 0.087, 8),
    graphite,
    -l * 0.35,
    h + 0.036,
    w * 0.26,
  )
  antenna.rotation.z = 0.1
  observed.add(antenna)
  for (const side of [-1, 1]) {
    observed.add(
      piece(
        side < 0 ? 'left_headlight' : 'right_headlight',
        new THREE.BoxGeometry(0.009, 0.018, 0.041),
        lamp,
        l * 0.48,
        h * 0.57,
        side * w * 0.3,
      ),
    )
  }
  observed.add(
    piece(
      'status_strip',
      new THREE.BoxGeometry(0.007, 0.018, w * 0.65),
      led,
      -l * 0.495,
      h * 0.62,
      0,
    ),
  )
  const ghost = observed.clone(true),
    ghostMaterial = new THREE.MeshBasicMaterial({
      color: initial.colors.reference,
      toneMapped: false,
      transparent: true,
      opacity: initial.mode === 'light' ? 0.32 : 0.25,
      depthWrite: false,
    })
  ghost.name = 'Expected rover'
  ghost.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.material = ghostMaterial
      object.castShadow = object.receiveShadow = false
    }
  })
  const group = new THREE.Group()
  group.add(observed, ghost)
  let fromL = 0,
    toL = 0,
    fromR = 0,
    toR = 0,
    fromT = 0,
    toT = 0,
    status: FrameStatus = 'docked',
    hasFrame = false
  let palette = initial
  const updateLED = () => {
    led.color.set(palette.colors[statusRole[status]])
    led.emissive.copy(led.color)
  }
  const place = (obj: THREE.Object3D, p: Pose) => {
    obj.position.set(p.x, 0, -p.y)
    obj.rotation.y = p.theta
  }
  return {
    group,
    observed,
    ghost,
    left,
    right,
    rotor,
    led,
    ghostMaterial,
    setPalette(next: ScenePalette) {
      palette = next
      ghostMaterial.color.set(next.colors.reference)
      ghostMaterial.opacity = next.mode === 'light' ? 0.32 : 0.25
      updateLED()
    },
    pose(actual: Pose, expected: Pose) {
      place(observed, actual)
      place(ghost, expected)
    },
    reset() {
      hasFrame = false
      fromL = toL = fromR = toR = fromT = toT = 0
      status = 'docked'
      left.rotation.z = right.rotation.z = rotor.rotation.y = 0
      updateLED()
      led.emissiveIntensity = 1.2
    },
    frame(f: TelemetryFrame, snap: boolean) {
      const dt = snap || !hasFrame ? 0 : Math.max(0, Math.min(0.25, f.t - toT))
      fromL = snap ? 0 : left.rotation.z
      fromR = snap ? 0 : right.rotation.z
      toL = wheelAngle(snap ? 0 : toL, f.sensors.wheels.leftRadS, dt)
      toR = wheelAngle(snap ? 0 : toR, f.sensors.wheels.rightRadS, dt)
      fromT = snap || !hasFrame ? f.t : toT
      toT = f.t
      if (status !== f.status) {
        status = f.status
        updateLED()
      }
      hasFrame = true
    },
    update(alpha: number) {
      const a = THREE.MathUtils.clamp(alpha, 0, 1),
        t = THREE.MathUtils.lerp(fromT, toT, a)
      left.rotation.z = THREE.MathUtils.lerp(fromL, toL, a)
      right.rotation.z = THREE.MathUtils.lerp(fromR, toR, a)
      rotor.rotation.y = (t * 9) % (2 * Math.PI)
      led.emissiveIntensity = statusIntensity(status, t)
    },
    dispose() {
      disposeTree(group)
    },
  }
}
export type RoverScene = ReturnType<typeof buildRover>
