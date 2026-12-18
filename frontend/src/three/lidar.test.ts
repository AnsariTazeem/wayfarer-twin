import { expect, it } from 'vitest'
import * as THREE from 'three'

import { makeFrame, makeWorld } from '../test/fixtures'
import { LidarScan } from './lidar'

it('places polar endpoints in rover-local coordinates and moves them with the displayed pose', () => {
  const scan = new LidarScan(
    { ...makeWorld().lidarSpec, angleStartDeg: -90, angleEndDeg: 90, rays: 3 },
    0.1,
  )
  const data = { ...makeFrame(0).sensors.lidar, rangesM: [1, 2, 3], valid: true }
  scan.setScan(data)
  const xyz = scan.points.geometry.getAttribute('position')
  expect(xyz.getZ(0)).toBeCloseTo(1)
  expect(xyz.getX(1)).toBeCloseTo(2.1)
  expect(xyz.getZ(2)).toBeCloseTo(-3)
  scan.pose({ x: 2, y: 3, theta: Math.PI / 2 })
  scan.group.updateMatrixWorld(true)
  const middle = scan.points.localToWorld(new THREE.Vector3(xyz.getX(1), xyz.getY(1), xyz.getZ(1)))
  expect(middle.x).toBeCloseTo(2)
  expect(middle.z).toBeCloseTo(-5.1)
  expect(scan.rays.geometry.drawRange.count).toBe(6)
  expect(scan.points.geometry.drawRange.count).toBe(3)
  scan.setEnabled(false)
  expect(scan.group.visible).toBe(false)
  scan.setScan({ ...data, valid: false })
  scan.setEnabled(true)
  expect(scan.group.visible).toBe(false)
  expect(scan.points.geometry.drawRange.count).toBe(0)
  scan.setScan(data)
  expect(scan.group.visible).toBe(true)
  scan.dispose()
})

it('draws the full finite fan without marking max-range beams as hits', () => {
  const spec = makeWorld().lidarSpec
  const scan = new LidarScan(spec, 0.1)
  const returns = Array<number>(spec.rays).fill(spec.maxRangeM)
  const data = { ...makeFrame(0).sensors.lidar, rangesM: returns, valid: true }
  scan.setScan(data)
  expect(scan.rays.geometry.drawRange.count).toBe(spec.rays * 2)
  expect(scan.points.geometry.drawRange.count).toBe(0)
  const positions = scan.rays.geometry.getAttribute('position')
  const colors = scan.rays.geometry.getAttribute('color')
  const beamLength = (i: number) =>
    Math.hypot(
      positions.getX(2 * i + 1) - positions.getX(2 * i),
      positions.getZ(2 * i + 1) - positions.getZ(2 * i),
    )
  for (let i = 0; i < spec.rays; i++) {
    expect(beamLength(i)).toBeCloseTo(spec.maxRangeM)
  }
  expect(colors.getW(1)).toBeLessThan(colors.getW(0))

  returns.fill(1.5, 0, 12)
  returns[33] = 2
  returns[34] = spec.maxRangeM + 1
  scan.setScan(data)
  expect(scan.rays.geometry.drawRange.count).toBe(spec.rays * 2)
  expect(scan.points.geometry.drawRange.count).toBe(13)
  expect(beamLength(0)).toBeCloseTo(1.5)
  expect(beamLength(33)).toBeCloseTo(2)
  expect(beamLength(34)).toBeCloseTo(spec.maxRangeM)
  expect(colors.getW(1)).toBeGreaterThan(colors.getW(2 * 34 + 1))
  scan.setScan({ ...data, valid: false })
  expect(scan.rays.geometry.drawRange.count).toBe(0)
  expect(scan.points.geometry.drawRange.count).toBe(0)
  scan.dispose()
})
