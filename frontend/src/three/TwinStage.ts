import * as THREE from 'three'

import { lerpPose } from '../lib/pose'
import type { Pose, TelemetryFrame, WorldSnapshot } from '../types/generated'
import { buildArena, type ArenaScene } from './arenaMesh'

import { buildRover, type RoverScene } from './rover'

const FRAME_INTERVAL_MS = 50
const SCENE_BACKGROUND = 0x101b26
const DEFAULT_DOCK: Pose = { x: -5.2, y: -3.1, theta: 0 }

export class TwinStage {
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 85)
  private rover: RoverScene | null = null
  private robotKey = ''
  private readonly key = new THREE.DirectionalLight(0xfff0d5, 2.7)
  private readonly dockLight = new THREE.PointLight(0x46ebec, 4, 3, 2)
  private readonly resizeObserver: ResizeObserver | null
  private arena: ArenaScene | null = null
  private rafId: number | null = null
  private lastDraw = 0
  private disposed = false
  private intervalMs = FRAME_INTERVAL_MS
  private frameStartedAt = 0
  private currentRunId: string | null = null
  private lastSeq: number | null = null
  private prevPose = { ...DEFAULT_DOCK }
  private nextPose = { ...DEFAULT_DOCK }
  private displayPose = { ...DEFAULT_DOCK }
  private prevExpected = { ...DEFAULT_DOCK }
  private nextExpected = { ...DEFAULT_DOCK }
  private displayExpected = { ...DEFAULT_DOCK }
  private world: WorldSnapshot | null = null

  static isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      ('WebGL2RenderingContext' in window || 'WebGLRenderingContext' in window)
    )
  }

  constructor(
    private readonly container: HTMLElement,
    renderer?: THREE.WebGLRenderer,
  ) {
    this.renderer =
      renderer ??
      new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
      })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.12
    this.renderer.shadowMap.enabled = true
    // Current Three.js applies soft PCF filtering with PCFShadowMap.
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.domElement.setAttribute('aria-label', 'Simulated rover and route in the arena')
    this.renderer.domElement.setAttribute('role', 'img')
    container.appendChild(this.renderer.domElement)
    this.scene.background = new THREE.Color(SCENE_BACKGROUND)
    this.scene.fog = new THREE.FogExp2(SCENE_BACKGROUND, 0.023)
    this.camera.position.set(0, 11.7, 8.8)
    this.camera.lookAt(0, 0, 0)
    const hemi = new THREE.HemisphereLight(0xd4e9f9, 0x273446, 1.55)
    this.key.position.set(5.5, 11, 4.5)
    this.key.castShadow = true
    this.key.shadow.mapSize.set(2048, 2048)
    Object.assign(this.key.shadow.camera, {
      left: -9,
      right: 9,
      top: 8,
      bottom: -8,
      near: 0.3,
      far: 32,
    })
    this.key.shadow.camera.updateProjectionMatrix()
    this.key.shadow.bias = -0.00035
    this.key.shadow.normalBias = 0.018
    this.key.shadow.radius = 2
    const rim = new THREE.DirectionalLight(0x73b3e8, 0.8)
    rim.position.set(-7, 6, -6)
    const warm = new THREE.PointLight(0xffb071, 9, 7, 2)
    warm.position.set(4.6, 2.3, 2.6)
    this.scene.add(hemi, this.key, rim, this.dockLight, warm)
    this.resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(this.resize) : null
    this.resizeObserver?.observe(container)
    window.addEventListener('resize', this.resize)
    document.addEventListener('visibilitychange', this.schedule)
    this.resize()
  }

  setWorld(world: WorldSnapshot | null) {
    if (this.disposed || this.world === world) return
    const robotKey = world ? JSON.stringify(world.robot) : ''
    if (robotKey !== this.robotKey) {
      if (this.rover) {
        this.scene.remove(this.rover.group)
        this.rover.dispose()
        this.rover = null
      }
      this.robotKey = robotKey
      if (world) {
        this.rover = buildRover(world.robot)
        this.scene.add(this.rover.group)
      }
    }
    this.rover?.reset()
    this.world = world
    if (this.arena) {
      this.scene.remove(this.arena.group)
      this.arena.dispose()
      this.arena = null
    }
    if (world) {
      this.arena = buildArena(world, this.renderer.capabilities.getMaxAnisotropy())
      this.scene.add(this.arena.group)
      this.dockLight.position.set(world.dock.x, 0.5, -world.dock.y)
    }
    const dock = world?.dock ?? DEFAULT_DOCK
    this.currentRunId = null
    this.lastSeq = null
    this.prevPose = this.nextPose = this.displayPose = { ...dock }
    this.prevExpected = this.nextExpected = this.displayExpected = { ...dock }
  }

  setSpeed(speed: number) {
    this.intervalMs = FRAME_INTERVAL_MS / Math.min(4, Math.max(0.5, speed))
  }
  applyFrame(frame: TelemetryFrame, opts?: { snap?: boolean }) {
    if (this.disposed) return
    const same = frame.runId === this.currentRunId
    if (same && !opts?.snap && this.lastSeq !== null && frame.seq <= this.lastSeq) return
    const snap = opts?.snap || !same || this.lastSeq === null
    this.currentRunId = frame.runId
    this.lastSeq = frame.seq
    this.frameStartedAt = performance.now()
    this.prevPose = snap ? frame.pose : this.displayPose
    this.nextPose = frame.pose
    this.prevExpected = snap ? frame.expectedPose : this.displayExpected
    this.nextExpected = frame.expectedPose
    this.arena?.setActive(frame.activeObstacles)
    this.rover?.frame(frame, Boolean(snap))
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.schedule()
    window.removeEventListener('resize', this.resize)
    document.removeEventListener('visibilitychange', this.schedule)
    this.resizeObserver?.disconnect()
    this.key.shadow.dispose()
    if (this.arena) {
      this.scene.remove(this.arena.group)
      this.arena.dispose()
    }
    this.rover?.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }
  private schedule = () => {
    const canDraw =
      !this.disposed &&
      !document.hidden &&
      this.container.clientWidth > 0 &&
      this.container.clientHeight > 0
    if (!canDraw) {
      if (this.rafId !== null) cancelAnimationFrame(this.rafId)
      this.rafId = null
      this.lastDraw = 0
    } else if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.tick)
    }
  }
  private resize = () => {
    if (this.disposed) return
    const w = this.container.clientWidth,
      h = this.container.clientHeight
    if (w > 0 && h > 0) {
      this.renderer.setSize(w, h, false)
      this.camera.aspect = w / h
      const scale = Math.max(1, 1.63 / this.camera.aspect)
      this.camera.position.set(0, 11.7 * scale, 8.8 * scale)
      this.camera.lookAt(0, 0, 0)
      this.camera.updateProjectionMatrix()
    }
    this.schedule()
  }
  private tick = (now: number) => {
    this.rafId = null
    if (
      this.disposed ||
      document.hidden ||
      this.container.clientWidth === 0 ||
      this.container.clientHeight === 0
    )
      return
    const dt = this.lastDraw ? Math.min(0.1, (now - this.lastDraw) / 1000) : 0
    this.lastDraw = now
    const alpha = (now - this.frameStartedAt) / this.intervalMs
    this.displayPose = lerpPose(this.prevPose, this.nextPose, alpha)
    this.displayExpected = lerpPose(this.prevExpected, this.nextExpected, alpha)
    this.rover?.pose(this.displayPose, this.displayExpected)
    this.rover?.update(alpha)
    this.arena?.update(dt)
    this.renderer.render(this.scene, this.camera)
    this.schedule()
  }
}
