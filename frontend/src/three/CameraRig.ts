import { MathUtils, PerspectiveCamera, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

import type { Pose, WorldSnapshot } from '../types/generated'
import {
  CAMERAS,
  CAMERA_TWEEN_SECONDS,
  cameraEase,
  dampChase,
  chasePose,
  type CameraPreset,
} from './cameraPresets'

type CameraWorld = Pick<WorldSnapshot, 'arena' | 'dock'>

/** Owns camera movement and input for one canvas. The stage supplies its displayed pose each frame. */
export class CameraRig {
  private readonly controls: OrbitControls
  private readonly originalTouchAction: string
  private readonly desired = { position: new Vector3(), target: new Vector3() }
  private readonly fromPosition = new Vector3()
  private readonly fromTarget = new Vector3()
  private readonly positionVelocity = new Vector3()
  private readonly targetVelocity = new Vector3()
  private world: CameraWorld | null = null
  private elapsed: number | null = null
  private snapNextTick = false
  private mode: CameraPreset = 'overview'
  private disposed = false

  constructor(
    readonly camera: PerspectiveCamera,
    private readonly canvas: HTMLCanvasElement,
    private readonly onPresetChange?: (mode: CameraPreset) => void,
  ) {
    this.originalTouchAction = canvas.style.touchAction ?? ''
    camera.position.copy(CAMERAS.overview.position)
    camera.lookAt(this.desired.target.copy(CAMERAS.overview.target))
    this.controls = new OrbitControls(camera, canvas)
    this.controls.enableRotate = false
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 1.6
    this.controls.maxDistance = 22
    this.controls.maxPolarAngle = 1.48
    this.controls.target.copy(CAMERAS.overview.target)
    this.controls.addEventListener('start', this.handleInput)
    this.tick(0, null)
  }

  get preset(): CameraPreset {
    return this.mode
  }

  setWorld(world: CameraWorld | null): void {
    this.world = world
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
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
  }

  setPreset(mode: CameraPreset, options?: { snap?: boolean }): void {
    if (this.disposed) return
    const changed = mode !== this.mode
    this.mode = mode
    this.positionVelocity.set(0, 0, 0)
    this.targetVelocity.set(0, 0, 0)
    this.snapNextTick = mode !== 'free' && !!options?.snap
    if (mode === 'free') {
      this.elapsed = null
    } else {
      // Flush old pan damping without moving the viewport when a button is pressed.
      this.fromPosition.copy(this.camera.position)
      this.fromTarget.copy(this.controls.target)
      this.controls.enableDamping = false
      this.controls.update()
      this.controls.enableDamping = true
      this.camera.position.copy(this.fromPosition)
      this.controls.target.copy(this.fromTarget)
      this.camera.lookAt(this.fromTarget)
      this.elapsed = this.snapNextTick ? null : 0
    }
    if (changed) this.onPresetChange?.(mode)
  }

  /** Null means no active or displayed run; Chase then frames the dock instead. */
  tick(dtSeconds: number, displayedPose: Pose | null, options?: { snap?: boolean }): void {
    if (this.disposed) return
    const dt = Number.isFinite(dtSeconds) ? Math.max(0, dtSeconds) : 0
    if (this.mode === 'free') {
      this.controls.update()
      this.clampView(this.camera.position, this.controls.target)
      return
    }

    this.locate(displayedPose)
    const { position, target } = this.desired
    this.clampView(position, target)
    if (options?.snap || this.snapNextTick) {
      this.elapsed = null
      this.snapNextTick = false
      this.positionVelocity.set(0, 0, 0)
      this.targetVelocity.set(0, 0, 0)
      this.camera.position.copy(position)
      this.controls.target.copy(target)
    } else if (this.elapsed !== null) {
      this.elapsed += dt
      const alpha = cameraEase(this.elapsed / CAMERA_TWEEN_SECONDS)
      this.camera.position.lerpVectors(this.fromPosition, position, alpha)
      this.controls.target.lerpVectors(this.fromTarget, target, alpha)
      if (alpha >= 1) this.elapsed = null
    } else if (this.mode === 'chase') {
      dampChase(this.camera.position, this.positionVelocity, position, dt)
      dampChase(this.controls.target, this.targetVelocity, target, dt)
    } else {
      this.camera.position.copy(position)
      this.controls.target.copy(target)
    }
    this.clampView(this.camera.position, this.controls.target)
    this.camera.lookAt(this.controls.target)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.controls.removeEventListener('start', this.handleInput)
    this.controls.dispose()
    this.canvas.style.touchAction = this.originalTouchAction
  }

  private readonly handleInput = (): void => this.setPreset('free')

  private locate(pose: Pose | null): void {
    if (this.mode === 'chase' && pose) {
      chasePose(pose, this.desired)
      return
    }
    const view = this.mode === 'top' ? CAMERAS.top : CAMERAS.overview
    const { position, target } = this.desired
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
    // Translate both ends so an overtravel correction does not rotate or zoom the camera.
    position.x += x - target.x
    position.y += y - target.y
    position.z += z - target.z
    target.set(x, y, z)
  }
}
