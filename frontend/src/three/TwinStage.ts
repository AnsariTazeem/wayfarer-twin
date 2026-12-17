import * as THREE from 'three'

import { lerpPose, toThreeXZ } from '../lib/pose'
import type { FrameStatus, Pose, TelemetryFrame, WorldSnapshot } from '../types/generated'

const FRAME_INTERVAL_MS = 50
const SCENE_BACKGROUND = 0x070b14
const DEFAULT_DOCK: Pose = { x: -5.2, y: -3.1, theta: 0 }

const STATUS_COLORS: Record<FrameStatus, number> = {
  moving: 0x22d3ee,
  turning: 0x22d3ee,
  blocked: 0xfbbf24,
  returning: 0xfb923c,
  docking: 0x818cf8,
  docked: 0x4ade80,
  aborted: 0xf87171,
}

interface DisposableObject extends THREE.Object3D {
  geometry?: THREE.BufferGeometry
  material?: THREE.Material | THREE.Material[]
}

function disposeObjectTree(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>()
  root.traverse((node) => {
    const disposable = node as DisposableObject
    disposable.geometry?.dispose()
    if (Array.isArray(disposable.material)) {
      for (const material of disposable.material) materials.add(material)
    } else if (disposable.material) {
      materials.add(disposable.material)
    }
  })
  for (const material of materials) material.dispose()
}

/**
 * Minimal Three.js stage for the walking skeleton: arena floor and outline,
 * route markers, an observed rover dot and a translucent expected-pose dot.
 * Poses are interpolated on rAF between 20 Hz frames using shortest-angle yaw.
 */
export class TwinStage {
  private readonly container: HTMLElement
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  private readonly camera: THREE.PerspectiveCamera
  private readonly staticGroup = new THREE.Group()
  private readonly roverGroup = new THREE.Group()
  private readonly expectedGroup = new THREE.Group()
  private readonly roverMaterial: THREE.MeshStandardMaterial
  private readonly resizeObserver: ResizeObserver | null = null

  private rafId = 0
  private disposed = false
  private intervalMs = FRAME_INTERVAL_MS
  private frameStartedAt = performance.now()
  private currentRunId: string | null = null
  private lastSeq: number | null = null
  private hasFrame = false
  private dockPose: Pose = { ...DEFAULT_DOCK }
  private displayPose: Pose = { ...DEFAULT_DOCK }
  private displayExpected: Pose = { ...DEFAULT_DOCK }
  private prevPose: Pose = { ...DEFAULT_DOCK }
  private nextPose: Pose = { ...DEFAULT_DOCK }
  private prevExpected: Pose = { ...DEFAULT_DOCK }
  private nextExpected: Pose = { ...DEFAULT_DOCK }

  static isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      'WebGLRenderingContext' in window
    )
  }

  constructor(container: HTMLElement) {
    this.container = container
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(SCENE_BACKGROUND)
    this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 80)
    this.camera.position.set(0, 10.8, 8.6)
    this.camera.lookAt(0, 0, 0.3)

    const hemisphere = new THREE.HemisphereLight(0x9fc4ff, 0x0a0f1c, 1.1)
    const key = new THREE.DirectionalLight(0xfff4e0, 2.1)
    key.position.set(5.5, 11, 4.5)
    const rim = new THREE.DirectionalLight(0x60a5fa, 0.6)
    rim.position.set(-7, 6, -6)
    this.scene.add(hemisphere, key, rim)

    this.roverMaterial = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x22d3ee,
      emissiveIntensity: 0.85,
      roughness: 0.35,
      metalness: 0.2,
    })

    this.buildRoverDot()
    this.scene.add(this.staticGroup, this.roverGroup, this.expectedGroup)

    this.resize()
    window.addEventListener('resize', this.resize)
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize())
      this.resizeObserver.observe(container)
    }
    this.rafId = requestAnimationFrame(this.tick)
  }

  setWorld(world: WorldSnapshot | null): void {
    if (this.disposed) return
    for (const child of [...this.staticGroup.children]) {
      this.staticGroup.remove(child)
    }
    disposeObjectTree(this.staticGroup)

    const arena = world?.arena ?? {
      widthM: 14,
      depthM: 9,
      innerWidthM: 13.7,
      innerDepthM: 8.7,
      wallThicknessM: 0.3,
      wallHeightM: 0.55,
    }
    const dock = world?.dock ?? { ...DEFAULT_DOCK, radiusM: 0.42 }

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(arena.widthM, arena.depthM),
      new THREE.MeshStandardMaterial({ color: 0x0d1628, roughness: 0.82, metalness: 0.18 }),
    )
    floor.rotation.x = -Math.PI / 2
    this.staticGroup.add(floor)

    const halfInnerW = arena.innerWidthM / 2
    const halfInnerD = arena.innerDepthM / 2
    const gridPoints: number[] = []
    for (let x = -Math.floor(halfInnerW); x <= Math.floor(halfInnerW); x += 1) {
      gridPoints.push(x, 0.006, -halfInnerD, x, 0.006, halfInnerD)
    }
    for (let y = -Math.floor(halfInnerD); y <= Math.floor(halfInnerD); y += 1) {
      gridPoints.push(-halfInnerW, 0.006, -y, halfInnerW, 0.006, -y)
    }
    const gridGeometry = new THREE.BufferGeometry()
    gridGeometry.setAttribute('position', new THREE.Float32BufferAttribute(gridPoints, 3))
    this.staticGroup.add(
      new THREE.LineSegments(
        gridGeometry,
        new THREE.LineBasicMaterial({ color: 0x1e3355, transparent: true, opacity: 0.55 }),
      ),
    )

    const outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-halfInnerW, 0.012, -halfInnerD),
        new THREE.Vector3(halfInnerW, 0.012, -halfInnerD),
        new THREE.Vector3(halfInnerW, 0.012, halfInnerD),
        new THREE.Vector3(-halfInnerW, 0.012, halfInnerD),
      ]),
      new THREE.LineBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.8 }),
    )
    this.staticGroup.add(outline)

    const wallMaterial = new THREE.MeshStandardMaterial({
      color: 0x131c2e,
      roughness: 0.6,
      metalness: 0.3,
    })
    const wallHeight = arena.wallHeightM
    const halfW = arena.widthM / 2
    const halfD = arena.depthM / 2
    const halfT = arena.wallThicknessM / 2
    const walls: [number, number, number, number, number][] = [
      [arena.widthM, wallHeight, arena.wallThicknessM, 0, halfD - halfT],
      [arena.widthM, wallHeight, arena.wallThicknessM, 0, -(halfD - halfT)],
      [arena.wallThicknessM, wallHeight, arena.depthM, halfW - halfT, 0],
      [arena.wallThicknessM, wallHeight, arena.depthM, -(halfW - halfT), 0],
    ]
    for (const [sx, sy, sz, px, pz] of walls) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), wallMaterial)
      wall.position.set(px, wallHeight / 2, pz)
      this.staticGroup.add(wall)
    }

    const markerMaterial = new THREE.MeshBasicMaterial({
      color: 0x64748b,
      transparent: true,
      opacity: 0.8,
      side: THREE.DoubleSide,
    })
    for (const waypoint of world?.waypoints ?? []) {
      if (waypoint.kind !== 'waypoint') continue
      const marker = new THREE.Mesh(new THREE.RingGeometry(0.07, 0.11, 24), markerMaterial)
      marker.rotation.x = -Math.PI / 2
      const { x, z } = toThreeXZ(waypoint.x, waypoint.y)
      marker.position.set(x, 0.012, z)
      this.staticGroup.add(marker)
    }

    if (world && world.routeOrder.length > 1) {
      const points: THREE.Vector3[] = []
      for (const index of world.routeOrder) {
        const waypoint = world.waypoints.find((item) => item.index === index)
        if (!waypoint) continue
        const { x, z } = toThreeXZ(waypoint.x, waypoint.y)
        points.push(new THREE.Vector3(x, 0.016, z))
      }
      if (points.length > 1) {
        this.staticGroup.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(points),
            new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.45 }),
          ),
        )
      }
    }

    const dockRing = new THREE.Mesh(
      new THREE.RingGeometry(dock.radiusM * 0.78, dock.radiusM, 40),
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
      }),
    )
    dockRing.rotation.x = -Math.PI / 2
    const dockPosition = toThreeXZ(dock.x, dock.y)
    dockRing.position.set(dockPosition.x, 0.014, dockPosition.z)
    this.staticGroup.add(dockRing)

    this.dockPose = { x: dock.x, y: dock.y, theta: 0 }
    if (!this.hasFrame) {
      this.displayPose = { ...this.dockPose }
      this.displayExpected = { ...this.dockPose }
      this.prevPose = { ...this.dockPose }
      this.nextPose = { ...this.dockPose }
      this.prevExpected = { ...this.dockPose }
      this.nextExpected = { ...this.dockPose }
    }
  }

  setSpeed(speed: number): void {
    const clamped = Math.min(4, Math.max(0.5, speed))
    this.intervalMs = FRAME_INTERVAL_MS / clamped
  }

  applyFrame(frame: TelemetryFrame, opts?: { snap?: boolean }): void {
    if (this.disposed) return
    const sameRun = frame.runId === this.currentRunId
    if (sameRun && this.lastSeq !== null && frame.seq <= this.lastSeq) return

    const snap = opts?.snap === true || !sameRun || !this.hasFrame
    this.currentRunId = frame.runId
    this.lastSeq = frame.seq
    this.hasFrame = true
    this.frameStartedAt = performance.now()

    const pose: Pose = {
      x: frame.pose.x,
      y: frame.pose.y,
      theta: frame.pose.theta,
    }
    const expected: Pose = {
      x: frame.expectedPose.x,
      y: frame.expectedPose.y,
      theta: frame.expectedPose.theta,
    }
    if (snap) {
      this.prevPose = { ...pose }
      this.nextPose = { ...pose }
      this.prevExpected = { ...expected }
      this.nextExpected = { ...expected }
      this.displayPose = { ...pose }
      this.displayExpected = { ...expected }
    } else {
      this.prevPose = { ...this.displayPose }
      this.nextPose = pose
      this.prevExpected = { ...this.displayExpected }
      this.nextExpected = expected
    }

    const color = STATUS_COLORS[frame.status] ?? STATUS_COLORS.moving
    this.roverMaterial.color.setHex(color)
    this.roverMaterial.emissive.setHex(color)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.rafId)
    window.removeEventListener('resize', this.resize)
    this.resizeObserver?.disconnect()
    disposeObjectTree(this.staticGroup)
    disposeObjectTree(this.roverGroup)
    disposeObjectTree(this.expectedGroup)
    this.staticGroup.clear()
    this.roverGroup.clear()
    this.expectedGroup.clear()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }

  private buildRoverDot(): void {
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.14, 24, 16), this.roverMaterial)
    body.scale.y = 0.62
    const heading = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.18, 16), this.roverMaterial)
    heading.rotation.z = -Math.PI / 2
    heading.position.x = 0.23
    const halo = new THREE.Mesh(
      new THREE.RingGeometry(0.2, 0.23, 32),
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
      }),
    )
    halo.rotation.x = -Math.PI / 2
    halo.position.y = -0.125
    this.roverGroup.add(body, heading, halo)
    this.roverGroup.position.y = 0.14

    const expectedDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 20, 12),
      new THREE.MeshBasicMaterial({
        color: 0x818cf8,
        transparent: true,
        opacity: 0.4,
        depthWrite: false,
      }),
    )
    expectedDot.scale.y = 0.62
    this.expectedGroup.add(expectedDot)
    this.expectedGroup.position.y = 0.09
  }

  private placeGroup(group: THREE.Group, pose: Pose): void {
    const { x, z } = toThreeXZ(pose.x, pose.y)
    group.position.x = x
    group.position.z = z
    group.rotation.y = pose.theta
  }

  private readonly resize = (): void => {
    if (this.disposed) return
    const width = Math.max(1, this.container.clientWidth || 800)
    const height = Math.max(1, this.container.clientHeight || 450)
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
  }

  private readonly tick = (now: number): void => {
    if (this.disposed) return
    this.rafId = requestAnimationFrame(this.tick)
    const alpha = Math.min(1, Math.max(0, (now - this.frameStartedAt) / this.intervalMs))
    this.displayPose = lerpPose(this.prevPose, this.nextPose, alpha)
    this.displayExpected = lerpPose(this.prevExpected, this.nextExpected, alpha)
    this.placeGroup(this.roverGroup, this.displayPose)
    this.placeGroup(this.expectedGroup, this.displayExpected)
    this.renderer.render(this.scene, this.camera)
  }
}
