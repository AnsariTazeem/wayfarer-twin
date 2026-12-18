import { MathUtils, PerspectiveCamera, Vector3 } from 'three'

import type { Pose, WorldSnapshot } from '../types/generated'
import {
  CAMERAS,
  CAMERA_TWEEN_SECONDS,
  OVERVIEW_FOV,
  cameraEase,
  dampChase,
  chasePose,
  overviewDistance,
  type CameraPreset,
} from './cameraPresets'

type CameraWorld = Pick<WorldSnapshot, 'arena' | 'dock'>
type Anchor = { x: number; y: number }
const INSPECTION_SCALE = 2
const INSPECTION_SECONDS = 0.24

/** Camera presets track world coordinates; inspection crops their projection without moving them. */
export class CameraRig {
  private readonly desired = { position: new Vector3(), target: new Vector3() }
  private readonly target = new Vector3()
  private readonly fromPosition = new Vector3()
  private readonly fromTarget = new Vector3()
  private readonly positionVelocity = new Vector3()
  private readonly targetVelocity = new Vector3()
  private readonly originalFov: number
  private fromFov: number
  private world: CameraWorld | null = null
  private elapsed: number | null = null
  private snapNextTick = false
  private mode: CameraPreset = 'overview'
  private disposed = false
  private width: number
  private height: number
  private fitDistance: number
  private lookingCloser = false
  private scale = 1
  private fromScale = 1
  private zoomElapsed: number | null = null
  private anchorX = 0.5
  private anchorY = 0.5

  constructor(
    readonly camera: PerspectiveCamera,
    private readonly canvas: HTMLCanvasElement,
    private readonly onPresetChange?: (mode: CameraPreset) => void,
  ) {
    this.originalFov = this.fromFov = camera.fov
    this.height = canvas.clientHeight || 1
    this.width = canvas.clientWidth || this.height * camera.aspect
    this.fitDistance = this.measureOverview()
    this.tick(0, null)
  }

  get preset(): CameraPreset {
    return this.mode
  }

  setWorld(world: CameraWorld | null): void {
    this.world = world
    this.fitDistance = this.measureOverview()
  }

  resize(width: number, height: number): void {
    if (
      this.disposed ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    )
      return
    this.width = width
    this.height = height
    this.camera.aspect = width / height
    this.fitDistance = this.measureOverview()
    this.applyProjection()
  }

  setInspectionZoom(active: boolean, anchor?: Anchor): void {
    if (this.disposed || this.lookingCloser === active) return
    this.lookingCloser = active
    if (active) {
      this.anchorX = anchor && Number.isFinite(anchor.x) ? MathUtils.clamp(anchor.x, 0, 1) : 0.5
      this.anchorY = anchor && Number.isFinite(anchor.y) ? MathUtils.clamp(anchor.y, 0, 1) : 0.5
    }
    this.fromScale = this.scale
    if (
      this.canvas.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')
        .matches
    ) {
      this.scale = active ? INSPECTION_SCALE : 1
      this.zoomElapsed = null
      this.applyProjection()
    } else {
      this.zoomElapsed = 0
    }
  }

  panInspection(dx: number, dy: number): void {
    if (this.disposed || !this.lookingCloser || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    // Cropping a 2x projection leaves one viewport of travel in each direction in total.
    const extra = this.scale - 1
    if (extra < 1e-6) return
    this.anchorX = MathUtils.clamp(this.anchorX - dx / (this.width * extra), 0, 1)
    this.anchorY = MathUtils.clamp(this.anchorY - dy / (this.height * extra), 0, 1)
    this.applyProjection()
  }

  private applyProjection(): void {
    if (this.scale === 1) {
      if (this.camera.view?.enabled) this.camera.clearViewOffset()
      else this.camera.updateProjectionMatrix()
      return
    }
    const cropWidth = this.width / this.scale
    const cropHeight = this.height / this.scale
    this.camera.setViewOffset(
      this.width,
      this.height,
      (this.width - cropWidth) * this.anchorX,
      (this.height - cropHeight) * this.anchorY,
      cropWidth,
      cropHeight,
    )
  }

  setPreset(mode: CameraPreset, options?: { snap?: boolean }): void {
    if (this.disposed) return
    const changed = mode !== this.mode
    this.mode = mode
    this.positionVelocity.set(0, 0, 0)
    this.targetVelocity.set(0, 0, 0)
    this.snapNextTick = !!options?.snap
    this.fromPosition.copy(this.camera.position)
    this.fromTarget.copy(this.target)
    this.fromFov = this.camera.fov
    this.elapsed = this.snapNextTick ? null : 0
    if (changed) this.onPresetChange?.(mode)
  }

  /** Null means no active or displayed run; Chase then frames the dock instead. */
  tick(dtSeconds: number, displayedPose: Pose | null, options?: { snap?: boolean }): void {
    if (this.disposed) return
    const dt = Number.isFinite(dtSeconds) ? Math.max(0, dtSeconds) : 0
    this.locate(displayedPose)
    const { position, target } = this.desired
    this.clampView(position, target)
    let fov = this.mode === 'overview' ? OVERVIEW_FOV : this.originalFov
    if (options?.snap || this.snapNextTick) {
      this.elapsed = null
      this.snapNextTick = false
      this.positionVelocity.set(0, 0, 0)
      this.targetVelocity.set(0, 0, 0)
      this.camera.position.copy(position)
      this.target.copy(target)
    } else if (this.elapsed !== null) {
      this.elapsed += dt
      const alpha = cameraEase(this.elapsed / CAMERA_TWEEN_SECONDS)
      this.camera.position.lerpVectors(this.fromPosition, position, alpha)
      this.target.lerpVectors(this.fromTarget, target, alpha)
      fov = MathUtils.lerp(this.fromFov, fov, alpha)
      if (alpha >= 1) this.elapsed = null
    } else if (this.mode === 'chase') {
      dampChase(this.camera.position, this.positionVelocity, position, dt)
      dampChase(this.target, this.targetVelocity, target, dt)
    } else {
      this.camera.position.copy(position)
      this.target.copy(target)
    }
    this.clampView(this.camera.position, this.target)
    this.camera.lookAt(this.target)
    let update = this.camera.fov !== fov
    this.camera.fov = fov
    if (this.zoomElapsed !== null) {
      this.zoomElapsed += dt
      const alpha = cameraEase(this.zoomElapsed / INSPECTION_SECONDS)
      this.scale = MathUtils.lerp(this.fromScale, this.lookingCloser ? INSPECTION_SCALE : 1, alpha)
      if (alpha === 1) this.zoomElapsed = null
      update = true
    }
    if (update) this.applyProjection()
  }

  dispose(): void {
    this.disposed = true
  }

  private measureOverview(): number {
    const arena = this.world?.arena
    return overviewDistance(arena?.widthM ?? 14, arena?.depthM ?? 9, this.camera.aspect)
  }

  private locate(pose: Pose | null): void {
    if (this.mode === 'chase' && pose) {
      chasePose(pose, this.desired)
      return
    }
    const { position, target } = this.desired
    if (this.mode === 'overview') {
      target.copy(CAMERAS.overview.target)
      position
        .copy(CAMERAS.overview.position)
        .normalize()
        .multiplyScalar(this.fitDistance)
        .add(target)
      return
    }
    const view = this.mode === 'top' ? CAMERAS.top : CAMERAS.dock
    const scale = MathUtils.clamp(1.63 / this.camera.aspect, 1, 1.4)
    target.copy(view.target)
    position.copy(view.position).sub(target).multiplyScalar(scale).add(target)
    if (this.mode === 'chase' && this.world) {
      position.x += this.world.dock.x
      position.z -= this.world.dock.y + target.z
      target.x = this.world.dock.x
      target.z = -this.world.dock.y
    }
  }

  private clampView(position: Vector3, target: Vector3): void {
    if (!this.world) return
    const { innerWidthM, innerDepthM } = this.world.arena
    const x = MathUtils.clamp(target.x, -innerWidthM / 2, innerWidthM / 2)
    const y = MathUtils.clamp(target.y, 0, 0.25)
    const z = MathUtils.clamp(target.z, -innerDepthM / 2, innerDepthM / 2)
    position.x += x - target.x
    position.y += y - target.y
    position.z += z - target.z
    target.set(x, y, z)
  }
}
