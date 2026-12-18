import * as THREE from 'three'

import { getAppearance, subscribeAppearance } from '../theme/appearance'
import { scenePalette, type ScenePalette } from './scenePalette'
import { InterpolatedFrame } from './interpolation'
import type { ReplayPoses } from '../replay/replaySource'
import { CameraRig } from './CameraRig'
import type { CameraPreset } from './cameraPresets'
import type { Pose, TelemetryFrame, WorldSnapshot } from '../types/generated'
import { buildArena, type ArenaScene } from './arenaMesh'

import { buildRover, type RoverScene } from './rover'
import { TrailSet } from './trailRibbon'
import { LidarScan } from './lidar'
import { DEFAULT_LAYERS, type LayerState } from './layers'

const FRAME_INTERVAL_MS = 50
const DEFAULT_DOCK: Pose = { x: -5.2, y: -3.1, theta: 0 }

export class TwinStage {
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 85)
  private palette = scenePalette(
    getAppearance().resolved,
    getComputedStyle(document.documentElement),
  )
  private readonly trails = new TrailSet(this.palette)
  private readonly unsubscribeAppearance: () => void
  private scan: LidarScan | null = null
  private layers: LayerState = { ...DEFAULT_LAYERS }
  private rover: RoverScene | null = null
  private robotKey = ''
  private locatedRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | null = null
  private readonly sky = new THREE.HemisphereLight()
  private readonly key = new THREE.DirectionalLight()
  private readonly rim = new THREE.DirectionalLight()
  private readonly dockLight = new THREE.PointLight(0xffffff, 4, 3, 2)
  private readonly fill = new THREE.PointLight(0xffffff, 9, 7, 2)
  private readonly resizeObserver: ResizeObserver | null
  private arena: ArenaScene | null = null
  private rafId: number | null = null
  private lastDraw = 0
  private disposed = false
  private intervalMs = FRAME_INTERVAL_MS
  private readonly rig: CameraRig
  private replayVersion: number | null = null
  private replayPoses: ReplayPoses | null = null
  private snapCamera = true
  private motion = new InterpolatedFrame(DEFAULT_DOCK)
  private currentRunId: string | null = null
  private lastSeq: number | null = null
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
    onPresetChange?: (mode: CameraPreset) => void,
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
    this.renderer.shadowMap.enabled = true
    // Current Three.js applies soft PCF filtering with PCFShadowMap.
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.domElement.setAttribute('aria-label', 'Simulated rover and route in the arena')
    this.renderer.domElement.setAttribute('role', 'img')
    container.appendChild(this.renderer.domElement)
    this.scene.background = new THREE.Color()
    this.scene.fog = new THREE.FogExp2(0, 0.023)
    this.rig = new CameraRig(this.camera, this.renderer.domElement, onPresetChange)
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
    this.rim.position.set(-7, 6, -6)
    this.fill.position.set(4.6, 2.3, 2.6)
    this.scene.add(this.trails.group, this.sky, this.key, this.rim, this.dockLight, this.fill)
    this.applyPalette(this.palette)
    this.unsubscribeAppearance = subscribeAppearance(() => {
      const { resolved } = getAppearance()
      if (!this.disposed && resolved !== this.palette.mode) {
        this.applyPalette(scenePalette(resolved, getComputedStyle(document.documentElement)))
        this.schedule()
      }
    })
    this.resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(this.resize) : null
    this.resizeObserver?.observe(container)
    window.addEventListener('resize', this.resize)
    document.addEventListener('visibilitychange', this.schedule)
    this.resize()
  }

  private applyPalette(next: ScenePalette) {
    const { colors } = next
    const daylight = next.mode === 'light'
    this.palette = next
    this.locatedRing?.material.color.set(colors.labelInk)
    if (this.scene.background instanceof THREE.Color) this.scene.background.set(colors.background)
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.set(colors.background)
      this.scene.fog.density = daylight ? 0.014 : 0.023
    }
    this.sky.color.set(colors.sky)
    this.sky.groundColor.set(colors.bounce)
    this.sky.intensity = daylight ? 1.25 : 1.55
    this.key.color.set(colors.key)
    this.key.intensity = daylight ? 2.0 : 2.7
    this.rim.color.set(colors.rim)
    this.rim.intensity = daylight ? 0.5 : 0.8
    this.fill.color.set(colors.fill)
    this.fill.intensity = daylight ? 2 : 9
    this.dockLight.color.set(colors.dockRing)
    this.dockLight.intensity = daylight ? 1 : 4
    this.renderer.toneMappingExposure = daylight ? 1.0 : 1.12
    this.trails.setPalette(next)
    this.rover?.setPalette(next)
    this.scan?.setPalette(next)
    this.arena?.setPalette(next)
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
        this.rover = buildRover(world.robot, this.palette)
        this.scene.add(this.rover.group)
      }
    }
    this.rover?.reset()
    this.trails.clear()
    if (this.scan) {
      this.scene.remove(this.scan.group)
      this.scan.dispose()
      this.scan = null
    }
    if (world) {
      this.scan = new LidarScan(world.lidarSpec, world.robot.lidarMount.forwardM, this.palette)
      this.scene.add(this.scan.group)
    }
    this.world = world
    if (this.arena) {
      this.scene.remove(this.arena.group)
      this.arena.dispose()
      this.arena = null
    }
    if (world) {
      this.arena = buildArena(world, this.renderer.capabilities.getMaxAnisotropy(), this.palette)
      this.scene.add(this.arena.group)
      this.dockLight.position.set(world.dock.x, 0.5, -world.dock.y)
    }
    this.setLayers(this.layers)
    this.rig.setWorld(world)
    this.replayVersion = null
    this.replayPoses = null
    this.setDisplayState(null)
  }

  /** A selection identifies the observed rover at a recorded sample, not an event location. */
  setLocatedPose(pose: Pick<Pose, 'x' | 'y'> | null) {
    if (this.disposed) return
    if (!pose || !this.world || !Number.isFinite(pose.x) || !Number.isFinite(pose.y)) {
      if (this.locatedRing) this.locatedRing.visible = false
      return
    }
    if (!this.locatedRing) {
      this.locatedRing = new THREE.Mesh(
        new THREE.RingGeometry(0.88, 1, 48),
        new THREE.MeshBasicMaterial({
          color: this.palette.colors.labelInk,
          depthTest: false,
          toneMapped: false,
        }),
      )
      this.locatedRing.rotation.x = -Math.PI / 2
      this.locatedRing.renderOrder = 3
      this.scene.add(this.locatedRing)
    }
    const chassis = this.world.robot.chassis
    this.locatedRing.scale.setScalar(0.72 * Math.hypot(chassis.lengthM, chassis.widthM))
    this.locatedRing.position.set(pose.x, 0.03, -pose.y)
    this.locatedRing.visible = true
  }

  setCamera(mode: CameraPreset, snap = false) {
    this.rig.setPreset(mode, { snap })
  }
  setInspectionZoom(zoomed: boolean, anchor?: { x: number; y: number }) {
    this.rig.setInspectionZoom(zoomed, anchor)
  }
  panInspection(dx: number, dy: number) {
    this.rig.panInspection(dx, dy)
  }
  setDisplayState(frame: TelemetryFrame | null) {
    if (this.disposed) return
    if (frame) {
      this.applyFrame(frame, { snap: true, appendTrail: false })
      return
    }
    this.currentRunId = null
    this.lastSeq = null
    this.snapCamera = true
    this.motion = new InterpolatedFrame(this.world?.dock ?? DEFAULT_DOCK)
    this.scan?.setScan(null)
    this.rover?.reset()
    this.arena?.setActive([], true)
    this.clearTrails()
  }
  applyReplay(frame: TelemetryFrame | null, poses: ReplayPoses | null, seekVersion: number) {
    const snap = this.replayVersion !== seekVersion
    this.replayVersion = seekVersion
    this.replayPoses = poses
    if (frame) this.applyFrame(frame, { snap, appendTrail: false })
    else if (this.currentRunId !== null) this.setDisplayState(null)
  }
  resumeLive() {
    if (this.replayVersion === null) return
    this.replayVersion = null
    this.replayPoses = null
    this.setDisplayState(null)
  }
  setLayers(layers: LayerState) {
    this.layers = layers
    this.trails.group.visible = layers.trails
    this.scan?.setEnabled(layers.lidar)
    if (this.rover) this.rover.ghost.visible = layers.ghost
    this.arena?.setLayer('labels', layers.labels)
    this.arena?.setLayer('route', layers.route)
  }
  prepareReplayTrails(frames: readonly TelemetryFrame[]) {
    this.trails.sync(frames)
  }
  revealTrails(count: number) {
    this.trails.reveal(count)
  }
  clearTrails() {
    this.trails.clear()
  }
  setSpeed(speed: number) {
    this.intervalMs = FRAME_INTERVAL_MS / Math.min(4, Math.max(0.5, speed))
  }
  applyFrame(
    frame: TelemetryFrame,
    opts?: { snap?: boolean; intervalMs?: number; appendTrail?: boolean },
  ) {
    if (this.disposed) return
    const same = frame.runId === this.currentRunId
    if (same && !opts?.snap && this.lastSeq !== null && frame.seq <= this.lastSeq) return
    const snap = opts?.snap || !same || this.lastSeq === null
    this.currentRunId = frame.runId
    this.lastSeq = frame.seq
    this.motion.accept(frame, performance.now(), opts?.intervalMs ?? this.intervalMs, Boolean(snap))
    this.snapCamera ||= Boolean(snap)
    this.arena?.setActive(frame.activeObstacles, Boolean(snap))
    this.rover?.frame(frame, Boolean(snap))
    if (opts?.appendTrail !== false) this.trails.append(frame)
    this.scan?.setScan(frame.sensors.lidar)
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeAppearance()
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
    this.scan?.dispose()
    this.trails.dispose()
    this.locatedRing?.geometry.dispose()
    this.locatedRing?.material.dispose()
    this.rig.dispose()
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
      this.rig.resize(w, h)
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
    const display = this.replayPoses ?? this.motion.sample(now)
    const { pose, expectedPose } = display
    this.rover?.pose(pose, expectedPose)
    this.rover?.update('alpha' in display && typeof display.alpha === 'number' ? display.alpha : 1)
    this.scan?.pose(pose)
    this.rig.tick(dt, this.currentRunId === null ? null : pose, { snap: this.snapCamera })
    this.snapCamera = false
    this.arena?.update(dt)
    this.renderer.render(this.scene, this.camera)
    this.schedule()
  }
}
