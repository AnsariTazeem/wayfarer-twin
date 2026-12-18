import { toThreeXZ } from '../lib/pose'
import type { Pose } from '../types/generated'

export type CameraPreset = 'overview' | 'top' | 'chase'

export interface CameraPoint {
  x: number
  y: number
  z: number
}

export interface CameraView {
  position: CameraPoint
  target: CameraPoint
}

export const CAMERAS = {
  overview: { position: { x: -1, y: Math.sqrt(2 / 3), z: 1 }, target: { x: 0, y: 0, z: 0 } },
  dock: { position: { x: 0, y: 10.8, z: 8.6 }, target: { x: 0, y: 0, z: 0.6 } },
  // A small north-facing tilt avoids a singular lookAt straight down with +Y up.
  top: { position: { x: 0, y: 15.5, z: 0.01 }, target: { x: 0, y: 0, z: 0 } },
} as const satisfies Readonly<Record<'overview' | 'top' | 'dock', CameraView>>

// A long lens and a 45°/30° view keep metric squares close to 2:1 diamonds.
export const OVERVIEW_FOV = 22
const TAN_HALF_FOV = Math.tan((OVERVIEW_FOV * Math.PI) / 360)

/** Fit the occupied mission area rather than framing the empty outer floor. */
export function overviewDistance(width: number, depth: number, aspect: number): number {
  // The dock, route and obstacles occupy the inner 90% across and 82% deep.
  const halfW = width * 0.45,
    halfD = depth * 0.41
  let distance = 0
  for (const x of [-halfW, halfW]) {
    for (const z of [-halfD, halfD]) {
      const across = (x + z) * Math.SQRT1_2
      const near = (z - x) * Math.SQRT1_2
      const towardCamera = (near * Math.sqrt(3)) / 2
      distance = Math.max(
        distance,
        towardCamera +
          Math.max(Math.abs(across) / aspect, Math.abs(near) / 2) / (TAN_HALF_FOV * 0.93),
      )
    }
  }
  return distance
}
export const CAMERA_TWEEN_SECONDS = 0.55
export const CHASE_DISTANCE_M = 2.7
export const CHASE_HEIGHT_M = 1.85

export function cameraEase(alpha: number): number {
  const t = Math.min(1, Math.max(0, alpha))
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
}

/** Exact critically damped response to a held target; velocity is in units per second. */
export function dampChase(
  value: CameraPoint,
  velocity: CameraPoint,
  goal: CameraPoint,
  dt: number,
) {
  const omega = 9
  const decay = Math.exp(-omega * dt)
  for (const axis of ['x', 'y', 'z'] as const) {
    const offset = value[axis] - goal[axis]
    const correction = velocity[axis] + omega * offset
    value[axis] = goal[axis] + (offset + correction * dt) * decay
    velocity[axis] = (velocity[axis] - omega * correction * dt) * decay
  }
}

/** Compute a view behind the displayed heading in Three coordinates. Reuse out per frame. */
export function chasePose(
  pose: Pose,
  out: CameraView = { position: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } },
): CameraView {
  const { x, z } = toThreeXZ(pose.x, pose.y)
  const forwardX = Math.cos(pose.theta)
  const forwardZ = -Math.sin(pose.theta)
  out.position.x = x - forwardX * CHASE_DISTANCE_M
  out.position.y = CHASE_HEIGHT_M
  out.position.z = z - forwardZ * CHASE_DISTANCE_M
  out.target.x = x + forwardX * 0.5
  out.target.y = 0.25
  out.target.z = z + forwardZ * 0.5
  return out
}
