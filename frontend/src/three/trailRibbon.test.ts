import { describe, expect, it } from 'vitest'

import { makeFrame } from '../test/fixtures'
import { TrailRibbon, TrailSet } from './trailRibbon'

describe('trail ribbons', () => {
  it('preallocates a centred strip and reveals whole segments without changing buffers', () => {
    const t = new TrailRibbon(0.08, 0x22ffbb, 'solid', 3)
    const positions = t.mesh.geometry.getAttribute('position')
    for (const x of [0, 1, 2, 3]) t.append({ x, y: 2, theta: 0 })
    expect(t.count).toBe(3)
    expect(t.mesh.geometry.drawRange.count).toBe(12)
    expect(positions.getZ(0)).toBeCloseTo(-2.04)
    expect(positions.getZ(1)).toBeCloseTo(-1.96)
    expect(t.mesh.geometry.getAttribute('lengthM').getX(4)).toBeCloseTo(2)
    t.reveal(2)
    expect(t.mesh.geometry.drawRange.count).toBe(6)
    expect(t.mesh.geometry.getAttribute('position')).toBe(positions)
    t.reveal(-1)
    expect(t.mesh.geometry.drawRange.count).toBe(0)
    t.reset()
    expect(t.count).toBe(0)
    t.mesh.geometry.dispose()
    t.mesh.material.dispose()
  })
  it('records each frame once, breaks gaps, seeks by sample count, and resets on a new source', () => {
    const trails = new TrailSet(),
      frames = [makeFrame(0), makeFrame(1), makeFrame(4)]
    trails.sync(frames)
    trails.sync(frames)
    expect(trails.observed.count).toBe(3)
    expect(Array.from(trails.observed.mesh.geometry.index!.array.slice(6, 12))).toEqual([
      2, 2, 2, 2, 2, 2,
    ])
    for (const t of [trails.observed, trails.expected, trails.odometry]) expect(t.count).toBe(3)
    trails.reveal(2)
    expect(trails.odometry.mesh.geometry.drawRange.count).toBe(6)
    frames.push(makeFrame(5))
    trails.sync(frames)
    expect(trails.expected.count).toBe(4)
    trails.sync([makeFrame(0, { runId: 'another' })])
    expect(trails.observed.count).toBe(1)
    trails.clear()
    expect(trails.observed.count).toBe(0)
    trails.dispose()
  })
})
