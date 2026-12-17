import type { Pose } from '../types/generated'

export const TWO_PI = Math.PI * 2

/** Wrap an angle to the half-open interval [-pi, pi). */
export function wrapAngle(angle: number): number {
  let wrapped = (angle + Math.PI) % TWO_PI
  if (wrapped < 0) wrapped += TWO_PI
  wrapped -= Math.PI
  return Object.is(wrapped, -0) ? 0 : wrapped
}

/** Interpolate two floor poses with shortest-path heading blending. */
export function lerpPose(previous: Pose, next: Pose, alpha: number): Pose {
  const t = Math.min(1, Math.max(0, alpha))
  return {
    x: previous.x + (next.x - previous.x) * t,
    y: previous.y + (next.y - previous.y) * t,
    theta: wrapAngle(previous.theta + wrapAngle(next.theta - previous.theta) * t),
  }
}

/** Floor-world (x, y) maps to Three.js (x, 0, -y); yaw is a rotation about +Y. */
export function toThreeXZ(x: number, y: number): { x: number; z: number } {
  return { x, z: -y }
}
