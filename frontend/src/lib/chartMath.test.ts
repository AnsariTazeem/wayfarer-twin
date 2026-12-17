import { describe, expect, it } from 'vitest'
import { downsampleIndices, nearestIndexByTime, niceTicks } from './chartMath'

describe('chartMath', () => {
  it('keeps both local extrema, endpoints and sorted samples under the hard cap', () => {
    const values = Array.from({ length: 5000 }, (_, index) => Math.sin(index * 0.01))
    values[2401] = 48
    values[2402] = -47
    const points = downsampleIndices(values, 1200)
    expect(points[0]).toBe(0)
    expect(points.at(-1)).toBe(4999)
    expect(points).toContain(2401)
    expect(points).toContain(2402)
    expect(points.length).toBeLessThanOrEqual(800)
    expect(points).toEqual([...new Set(points)].sort((a, b) => a - b))
    expect(downsampleIndices(values, 0)).toEqual([])
    expect(downsampleIndices([null, 2])).toEqual([0, 1])
    expect(downsampleIndices(values, 2)).toEqual([0, 4999])
  })

  it('uses clean 1-2-5 steps and covers flat, negative, normal and invalid ranges', () => {
    expect(niceTicks(-3, 6)).toEqual([-4, -2, 0, 2, 4, 6])
    expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100])
    expect(niceTicks(31.5, 31.5)[0]).toBeLessThan(31.5)
    expect(niceTicks(31.5, 31.5).at(-1)).toBeGreaterThan(31.5)
    expect(niceTicks(NaN, Infinity)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1])
  })

  it('uses original ordered frames and settles an equidistant tie on the earlier frame', () => {
    const rows = [{ t: 0 }, { t: 0.5 }, { t: 2 }, { t: 7 }]
    expect(nearestIndexByTime(rows, 1.25)).toBe(1)
    expect(nearestIndexByTime(rows, 6.1)).toBe(3)
    expect(nearestIndexByTime(rows, -10)).toBe(0)
    expect(nearestIndexByTime(rows, 100)).toBe(3)
    expect(nearestIndexByTime(rows, NaN)).toBe(-1)
    expect(nearestIndexByTime([], 1)).toBe(-1)
  })
})
