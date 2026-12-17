import { describe, expect, it } from 'vitest'

import { lerpPose, toThreeXZ, wrapAngle } from './pose'

describe('wrapAngle', () => {
  it('wraps into the half-open interval [-pi, pi)', () => {
    expect(wrapAngle(0)).toBe(0)
    expect(wrapAngle(Math.PI)).toBeCloseTo(-Math.PI, 12)
    expect(wrapAngle(-Math.PI)).toBeCloseTo(-Math.PI, 12)
    expect(wrapAngle((3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2, 12)
    expect(wrapAngle((-3 * Math.PI) / 2)).toBeCloseTo(Math.PI / 2, 12)
    expect(wrapAngle(4 * Math.PI + 0.25)).toBeCloseTo(0.25, 12)
  })
})

describe('lerpPose', () => {
  it('interpolates position and heading and clamps alpha', () => {
    const previous = { x: -5, y: -3, theta: 0 }
    const next = { x: -4, y: -2, theta: 1 }

    expect(lerpPose(previous, next, 0.25)).toEqual({ x: -4.75, y: -2.75, theta: 0.25 })
    expect(lerpPose(previous, next, -1)).toEqual(previous)
    expect(lerpPose(previous, next, 2)).toEqual(next)
  })

  it('takes the shortest path across the +/-pi wrap', () => {
    const previous = { x: 0, y: 0, theta: 3.0 }
    const next = { x: 0, y: 0, theta: -3.0 }

    const quarter = lerpPose(previous, next, 0.25)
    const threeQuarter = lerpPose(previous, next, 0.75)

    expect(quarter.theta).toBeGreaterThan(3.0)
    expect(quarter.theta).toBeLessThan(Math.PI)
    expect(threeQuarter.theta).toBeLessThan(-3.0)
    expect(threeQuarter.theta).toBeGreaterThan(-Math.PI)
    // A long-way interpolation would cross 0 instead of rotating past pi.
    expect(Math.abs(lerpPose(previous, next, 0.5).theta)).toBeCloseTo(Math.PI, 6)
  })
})

describe('toThreeXZ', () => {
  it('maps floor y to negative Three z', () => {
    expect(toThreeXZ(1.5, -2)).toEqual({ x: 1.5, z: 2 })
    expect(toThreeXZ(-5.2, -3.1)).toEqual({ x: -5.2, z: 3.1 })
  })
})
