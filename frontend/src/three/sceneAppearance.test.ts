import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'

import { makeFrame, makeWorld } from '../test/fixtures'
import { setAppearancePreference } from '../theme/appearance'
import { TwinStage } from './TwinStage'
import { scenePalette } from './scenePalette'

afterEach(() => {
  document.documentElement.style.removeProperty('--track-observed')
  setAppearancePreference('system')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('resolves individual CSS roles without changing the defaults for other scenes', () => {
  const palette = scenePalette('light', {
    getPropertyValue: (key) => (key === '--track-reference' ? ' #503091 ' : ''),
  })
  expect(palette.colors.reference).toBe('#503091')
  expect(palette.colors.floor).toBe(scenePalette('light').colors.floor)
  expect(scenePalette('light').colors.reference).not.toBe(palette.colors.reference)
})

it.each(['live', 'paused replay'] as const)(
  'repaints a %s scene without replacing data or resources',
  (mode) => {
    setAppearancePreference('dark')
    const noop = () => undefined
    const ctx = {
      fillRect: noop,
      clearRect: noop,
      beginPath: noop,
      arc: noop,
      fill: noop,
      stroke: noop,
      fillText: noop,
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    )
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    let draw!: FrameRequestCallback
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      draw = callback
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', noop)
    const host = document.createElement('div')
    Object.defineProperties(host, { clientWidth: { value: 800 }, clientHeight: { value: 480 } })
    let scene!: THREE.Scene, camera!: THREE.Camera
    const canvas = document.createElement('canvas')
    const renderer = {
      domElement: canvas,
      shadowMap: {},
      capabilities: { getMaxAnisotropy: () => 4 },
      setPixelRatio: noop,
      setSize: noop,
      dispose: noop,
      forceContextLoss: noop,
      render: (s: THREE.Scene, c: THREE.Camera) => {
        scene = s
        camera = c
      },
    }
    const stage = new TwinStage(host, renderer as unknown as THREE.WebGLRenderer)
    try {
      const world = makeWorld()
      const frame = makeFrame(1, { status: 'blocked' })
      const frontRay = Math.floor(world.lidarSpec.rays / 2)
      const echoes = [1.32, 1.3, 1.32]
      const rangesM = frame.sensors.lidar.rangesM.slice()
      rangesM.splice(frontRay - 1, echoes.length, ...echoes)
      frame.sensors.lidar = { ...frame.sensors.lidar, rangesM, minRangeM: 1.3, frontRangeM: 1.3 }
      const frames = [makeFrame(0), frame, makeFrame(2)]
      stage.setWorld(world)
      stage.setCamera('top', true)
      let expectedX = frame.pose.x
      if (mode === 'live') {
        stage.applyFrame(frames[0])
        stage.applyFrame(frame, { snap: true })
      } else {
        expectedX += 0.004
        const poses = { ...frame, pose: { ...frame.pose, x: expectedX } }
        stage.prepareReplayTrails(frames)
        stage.revealTrails(2)
        stage.applyReplay(frame, poses, 1)
      }
      draw(performance.now() + 1000)
      const arena = scene.getObjectByName('Arena')!
      const floor = arena.getObjectByName('Arena floor') as THREE.Mesh<
        THREE.PlaneGeometry,
        THREE.ShaderMaterial
      >
      const label = arena.getObjectByName('Waypoint 1') as THREE.Sprite
      const ground = floor.material
      const ink = ground.uniforms.cellInk.value as THREE.Color
      const badge = label.material.map!
      const badgeRevision = badge.version
      const floorDispose = vi.spyOn(ground, 'dispose')
      const geometryDispose = vi.spyOn(floor.geometry, 'dispose')
      const badgeDispose = vi.spyOn(badge, 'dispose')
      const trails = scene.getObjectByName('Motion trails')!.children as THREE.Mesh<
        THREE.BufferGeometry,
        THREE.ShaderMaterial
      >[]
      const buffers = trails.map((t) => t.geometry.getAttribute('position'))
      const scan = scene.getObjectByName('LiDAR scan')!
      const hits = scan.children[1] as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
      const sensorPositions = hits.geometry.getAttribute('position')
      expect(hits.geometry.drawRange.count).toBe(echoes.length)
      const endpoints = sensorPositions.array.slice(0, echoes.length * 3)
      const rover = scene.getObjectByName('Wayfarer Mk II')!
      const led = rover.getObjectByName('status_strip') as THREE.Mesh<
        THREE.BufferGeometry,
        THREE.MeshStandardMaterial
      >
      const cameraPosition = camera.position.clone()
      expect(rover.position.x).toBe(expectedX)
      document.documentElement.style.setProperty('--track-observed', '#126777')
      setAppearancePreference('light')
      draw(performance.now() + 2000)
      expect(host.firstChild).toBe(canvas)
      expect(scene.getObjectByName('Arena')).toBe(arena)
      expect(camera.position.toArray()).toEqual(cameraPosition.toArray())
      expect(rover.position.x).toBe(expectedX)
      const palette = scenePalette('light', getComputedStyle(document.documentElement))
      expect((scene.background as THREE.Color).getHexString()).toBe(
        new THREE.Color(palette.colors.background).getHexString(),
      )
      expect(scene.fog!.color.equals(scene.background as THREE.Color)).toBe(true)
      expect(floor.material).toBe(ground)
      expect(ground.uniforms.cellInk.value).toBe(ink)
      expect(ink.equals(new THREE.Color(palette.colors.floor))).toBe(true)
      expect(ground.uniforms.lineInk.value.equals(new THREE.Color(palette.colors.grid))).toBe(true)
      expect(ground.uniforms.backgroundInk.value.equals(scene.background as THREE.Color)).toBe(true)
      expect(label.material.map).toBe(badge)
      expect(badge.version).toBeGreaterThan(badgeRevision)
      expect(trails.map((t) => t.material.uniforms.pattern.value)).toEqual([0, 1, 2])
      expect(trails.map((t) => t.material.uniforms.tint.value.getHexString())).toEqual(
        [palette.colors.observed, palette.colors.reference, palette.colors.odometry].map((c) =>
          new THREE.Color(c).getHexString(),
        ),
      )
      trails.forEach((t, i) => {
        expect(t.geometry.getAttribute('position')).toBe(buffers[i])
        expect(t.geometry.drawRange.count).toBe(6)
      })
      expect(scan.visible).toBe(true)
      expect(hits.geometry.getAttribute('position')).toBe(sensorPositions)
      expect(hits.geometry.drawRange.count).toBe(echoes.length)
      expect(sensorPositions.array.slice(0, echoes.length * 3)).toEqual(endpoints)
      expect(hits.material.color.equals(new THREE.Color(palette.colors.scan))).toBe(true)
      expect(led.material.color.equals(new THREE.Color(palette.colors.warning))).toBe(true)
      setAppearancePreference('dark')
      expect(floorDispose).not.toHaveBeenCalled()
      expect(geometryDispose).not.toHaveBeenCalled()
      expect(badgeDispose).not.toHaveBeenCalled()
      if (mode === 'live') {
        stage.applyFrame(frames[2])
        expect(trails[0].geometry.drawRange.count).toBe(12)
      }
      stage.dispose()
      expect(floorDispose).toHaveBeenCalledOnce()
      expect(geometryDispose).toHaveBeenCalledOnce()
      expect(badgeDispose).toHaveBeenCalledOnce()
      const lastInk = ink.clone()
      setAppearancePreference('light')
      expect(ink.equals(lastInk)).toBe(true)
    } finally {
      stage.dispose()
    }
  },
)
