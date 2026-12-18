import * as THREE from 'three'

import type { LidarData, LidarSpec, Pose } from '../types/generated'
import { scenePalette, type ScenePalette } from './scenePalette'
import { disposeTree } from './arenaMesh'

export class LidarScan {
  readonly group = new THREE.Group()
  readonly rays: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
  private readonly hits: THREE.BufferAttribute
  private readonly lines: THREE.BufferAttribute
  private readonly lineColors: THREE.BufferAttribute
  private readonly cos: Float32Array
  private readonly sin: Float32Array
  private valid = false
  private enabled = true
  constructor(
    private readonly spec: LidarSpec,
    private readonly sensorOffset: number,
    palette = scenePalette('dark'),
  ) {
    const count = spec.rays
    this.cos = new Float32Array(count)
    this.sin = new Float32Array(count)
    this.hits = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(
      THREE.DynamicDrawUsage,
    )
    this.lines = new THREE.BufferAttribute(new Float32Array(count * 6), 3).setUsage(
      THREE.DynamicDrawUsage,
    )
    // White RGB preserves the theme color; per-vertex alpha softens open-space strokes.
    this.lineColors = new THREE.BufferAttribute(new Float32Array(count * 8).fill(1), 4).setUsage(
      THREE.DynamicDrawUsage,
    )
    for (let i = 0; i < count; i++) {
      const a = THREE.MathUtils.degToRad(
        spec.angleStartDeg + ((spec.angleEndDeg - spec.angleStartDeg) * i) / Math.max(1, count - 1),
      )
      this.cos[i] = Math.cos(a)
      this.sin[i] = Math.sin(a)
    }
    const gp = new THREE.BufferGeometry(),
      gr = new THREE.BufferGeometry()
    gp.setAttribute('position', this.hits)
    gr.setAttribute('position', this.lines)
    gr.setAttribute('color', this.lineColors)
    gp.setDrawRange(0, 0)
    gr.setDrawRange(0, 0)
    this.points = new THREE.Points(
      gp,
      new THREE.PointsMaterial({
        toneMapped: false,
        size: 0.045,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
      }),
    )
    this.rays = new THREE.LineSegments(
      gr,
      new THREE.LineBasicMaterial({
        toneMapped: false,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
      }),
    )
    this.points.frustumCulled = this.rays.frustumCulled = false
    this.group.name = 'LiDAR scan'
    this.group.add(this.rays, this.points)
    this.group.visible = false
    this.setPalette(palette)
  }
  setPalette({ mode, colors }: ScenePalette) {
    this.points.material.color.set(colors.scan)
    this.rays.material.color.set(colors.scan)
    this.rays.material.opacity = mode === 'light' ? 0.22 : 0.17
  }
  setEnabled(next: boolean) {
    this.enabled = next
    this.group.visible = this.enabled && this.valid
  }
  setScan(scan: LidarData | null) {
    this.valid = Boolean(scan?.valid && scan.rangesM.length === this.spec.rays)
    this.group.visible = this.valid && this.enabled
    if (!this.valid || !scan) {
      this.points.geometry.setDrawRange(0, 0)
      this.rays.geometry.setDrawRange(0, 0)
      return
    }
    let hits = 0,
      beams = 0
    for (let i = 0; i < scan.rangesM.length; i++) {
      const r = scan.rangesM[i]
      if (!Number.isFinite(r) || r <= 0) continue
      const range = Math.min(r, this.spec.maxRangeM),
        x = this.sensorOffset + range * this.cos[i],
        z = -range * this.sin[i]
      const reflected = r < this.spec.maxRangeM

      this.lines.setXYZ(2 * beams, this.sensorOffset, 0.045, 0)
      this.lines.setXYZ(2 * beams + 1, x, 0.045, z)
      this.lineColors.setW(2 * beams, reflected ? 1 : 0.75)
      this.lineColors.setW(2 * beams + 1, reflected ? 1 : 0.25)
      beams++

      // The fan remains visible in open space; only actual returns get a hit marker.
      if (reflected) {
        this.hits.setXYZ(hits, x, 0.054, z)
        hits++
      }
    }
    this.hits.needsUpdate = this.lines.needsUpdate = this.lineColors.needsUpdate = true
    this.points.geometry.setDrawRange(0, hits)
    this.rays.geometry.setDrawRange(0, beams * 2)
  }
  pose(p: Pose) {
    this.group.position.set(p.x, 0, -p.y)
    this.group.rotation.y = p.theta
  }
  dispose() {
    disposeTree(this.group)
  }
}
