import * as THREE from 'three'

import { HISTORY_CAPACITY } from '../lib/frameJournal'
import type { Pose, TelemetryFrame } from '../types/generated'
import { scenePalette, type ScenePalette } from './scenePalette'
import { disposeTree } from './arenaMesh'

export const TRAIL_LIMIT = HISTORY_CAPACITY
type Pattern = 'solid' | 'dashed' | 'dotted'
const vertexShader = `
  attribute float side;
  attribute float lengthM;
  varying float vSide;
  varying float vDistance;
  void main() {
    vSide=side; vDistance=lengthM;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
  }`
const fragmentShader = `
  uniform vec3 tint;
  uniform int pattern;
  varying float vSide;
  varying float vDistance;
  void main() {
    float fade=1.0-smoothstep(0.33,0.50,abs(vSide));
    float mask=1.0;
    if(pattern==1) mask=1.0-step(0.65,fract(vDistance/0.32));
    if(pattern==2) mask=1.0-step(0.34,fract(vDistance/0.16));
    if(mask*fade<0.02)discard;
    gl_FragColor=vec4(tint,0.92*mask*fade);
    #include <colorspace_fragment>
  }`

/** Growing two-vertex strip with one indexed segment per telemetry sample. */
export class TrailRibbon {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private readonly positions: THREE.BufferAttribute
  private readonly lengths: THREE.BufferAttribute
  private readonly indices: THREE.BufferAttribute
  private readonly centres: Float32Array
  private readonly arcs: Float32Array
  count = 0
  constructor(
    private readonly width: number,
    tint: THREE.ColorRepresentation,
    pattern: Pattern,
    private readonly limit = TRAIL_LIMIT,
    private readonly elevation = 0.026,
  ) {
    this.centres = new Float32Array(limit * 2)
    this.arcs = new Float32Array(limit)
    const g = new THREE.BufferGeometry(),
      sides = new Float32Array(limit * 2)
    for (let i = 0; i < limit; i++) {
      sides[i * 2] = -0.5
      sides[i * 2 + 1] = 0.5
    }
    this.positions = new THREE.BufferAttribute(new Float32Array(limit * 6), 3).setUsage(
      THREE.DynamicDrawUsage,
    )
    this.lengths = new THREE.BufferAttribute(new Float32Array(limit * 2), 1).setUsage(
      THREE.DynamicDrawUsage,
    )
    this.indices = new THREE.BufferAttribute(
      new Uint16Array(Math.max(0, (limit - 1) * 6)),
      1,
    ).setUsage(THREE.DynamicDrawUsage)
    g.setIndex(this.indices)
    g.setAttribute('position', this.positions)
    g.setAttribute('side', new THREE.BufferAttribute(sides, 1))
    g.setAttribute('lengthM', this.lengths)
    g.setDrawRange(0, 0)
    this.mesh = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms: {
          tint: { value: new THREE.Color(tint) },
          pattern: { value: pattern === 'solid' ? 0 : pattern === 'dashed' ? 1 : 2 },
        },
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
      }),
    )
    this.mesh.frustumCulled = false
  }
  setTint(tint: THREE.ColorRepresentation) {
    this.mesh.material.uniforms.tint.value.set(tint)
  }
  append(p: Pose, breakBefore = false) {
    const i = this.count
    if (i >= this.limit) return
    this.centres[2 * i] = p.x
    this.centres[2 * i + 1] = -p.y
    const dx = i ? p.x - this.centres[2 * i - 2] : 0,
      dz = i ? -p.y - this.centres[2 * i - 1] : 0,
      dist = Math.hypot(dx, dz)
    this.arcs[i] = i ? this.arcs[i - 1] + (breakBefore ? 0 : dist) : 0
    const tangentX = dist > 0.00001 && !breakBefore ? dx / dist : Math.cos(p.theta),
      tangentZ = dist > 0.00001 && !breakBefore ? dz / dist : -Math.sin(p.theta)
    const offsetX = (-tangentZ * this.width) / 2,
      offsetZ = (tangentX * this.width) / 2
    const setEdge = (j: number) => {
      this.positions.setXYZ(
        2 * j,
        this.centres[2 * j] - offsetX,
        this.elevation,
        this.centres[2 * j + 1] - offsetZ,
      )
      this.positions.setXYZ(
        2 * j + 1,
        this.centres[2 * j] + offsetX,
        this.elevation,
        this.centres[2 * j + 1] + offsetZ,
      )
    }
    if (i > 0 && !breakBefore && dist > 0.00001) setEdge(i - 1)
    setEdge(i)
    this.lengths.setX(2 * i, this.arcs[i])
    this.lengths.setX(2 * i + 1, this.arcs[i])
    if (i) {
      const a = 2 * i - 2,
        b = a + 1,
        c = a + 2,
        d = a + 3,
        idx = (i - 1) * 6
      const array = this.indices.array
      array[idx] = a
      array[idx + 1] = breakBefore ? a : c
      array[idx + 2] = breakBefore ? a : b
      array[idx + 3] = breakBefore ? a : b
      array[idx + 4] = breakBefore ? a : c
      array[idx + 5] = breakBefore ? a : d
      dirty(this.indices, idx, 6)
    }
    dirty(this.positions, Math.max(0, (i - 1) * 6), i ? 12 : 6)
    dirty(this.lengths, i * 2, 2)
    this.count++
    this.reveal(this.count)
  }
  reveal(count: number) {
    this.mesh.geometry.setDrawRange(0, Math.max(0, Math.min(this.count, Math.floor(count)) - 1) * 6)
  }
  reset() {
    this.count = 0
    this.reveal(0)
  }
}

function dirty(attribute: THREE.BufferAttribute, start: number, count: number) {
  const range = attribute.updateRanges[0]
  if (range) {
    const end = Math.max(range.start + range.count, start + count)
    range.start = Math.min(range.start, start)
    range.count = end - range.start
  } else attribute.addUpdateRange(start, count)
  attribute.needsUpdate = true
}

export class TrailSet {
  readonly group = new THREE.Group()
  readonly observed: TrailRibbon
  readonly expected: TrailRibbon
  readonly odometry: TrailRibbon
  private run: string | null = null
  private lastSeq: number | null = null
  private history: readonly TelemetryFrame[] | null = null
  private processed = 0
  constructor(palette = scenePalette('dark')) {
    this.observed = new TrailRibbon(0.075, palette.colors.observed, 'solid', TRAIL_LIMIT, 0.024)
    this.expected = new TrailRibbon(0.06, palette.colors.reference, 'dashed', TRAIL_LIMIT, 0.026)
    this.odometry = new TrailRibbon(0.04, palette.colors.odometry, 'dotted', TRAIL_LIMIT, 0.028)
    this.group.name = 'Motion trails'
    this.group.add(this.observed.mesh, this.expected.mesh, this.odometry.mesh)
  }
  setPalette({ colors }: ScenePalette) {
    this.observed.setTint(colors.observed)
    this.expected.setTint(colors.reference)
    this.odometry.setTint(colors.odometry)
  }
  clear() {
    this.observed.reset()
    this.expected.reset()
    this.odometry.reset()
    this.run = null
    this.lastSeq = null
    this.history = null
    this.processed = 0
  }
  append(frame: TelemetryFrame) {
    if (this.run !== frame.runId) {
      this.clear()
      this.run = frame.runId
    }
    if (this.lastSeq !== null && frame.seq <= this.lastSeq) return
    const gap = this.lastSeq !== null && frame.seq !== this.lastSeq + 1
    this.observed.append(frame.pose, gap)
    this.expected.append(frame.expectedPose, gap)
    this.odometry.append(frame.odomPose, gap)
    this.lastSeq = frame.seq
  }
  sync(frames: readonly TelemetryFrame[]) {
    if (
      this.history !== frames ||
      this.processed > frames.length ||
      this.run !== (frames[0]?.runId ?? null)
    ) {
      this.clear()
      this.run = frames[0]?.runId ?? null
      this.history = frames
    }
    // The live journal grows in place; archived frames are processed once.
    const end = Math.min(frames.length, TRAIL_LIMIT)
    for (let i = this.processed; i < end; i++) {
      this.append(frames[i])
    }
    this.processed = end
  }
  reveal(count: number) {
    this.observed.reveal(count)
    this.expected.reveal(count)
    this.odometry.reveal(count)
  }
  dispose() {
    disposeTree(this.group)
  }
}
