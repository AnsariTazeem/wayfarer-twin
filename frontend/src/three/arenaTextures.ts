import * as THREE from 'three'
import type { ScenePalette } from './scenePalette'

type Painter = (ctx: CanvasRenderingContext2D, size: number) => void

function texture(
  size: number,
  paint: Painter,
  previous?: THREE.CanvasTexture | null,
): THREE.CanvasTexture | null {
  const canvas: HTMLCanvasElement = previous?.image ?? document.createElement('canvas')
  if (!previous) canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  paint(ctx, size)
  const map = previous ?? new THREE.CanvasTexture(canvas)
  map.needsUpdate = true
  map.colorSpace = THREE.SRGBColorSpace
  return map
}

/** A repeating one-metre floor tile; grid weight stays in world units. */
export function floorTexture(
  width: number,
  depth: number,
  anisotropy: number,
  palette: ScenePalette,
  previous?: THREE.CanvasTexture | null,
) {
  const map = texture(
    256,
    (ctx, size) => {
      ctx.fillStyle = palette.colors.floor
      ctx.fillRect(0, 0, size, size)
      let seed = 0x53acf
      const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
      for (let i = 0; i < size * 12; i++) {
        ctx.fillStyle = random() > 0.5 ? 'rgba(230,240,238,.06)' : 'rgba(5,13,22,.08)'
        ctx.fillRect(random() * size, random() * size, 1.3, 1)
      }
      ctx.fillStyle = palette.colors.grid
      ctx.fillRect(size / 2, 0, 1, size)
      ctx.fillRect(0, size / 2, size, 1)
      ctx.fillStyle = palette.colors.gridMajor
      ctx.fillRect(0, 0, 2, size)
      ctx.fillRect(0, 0, size, 2)
    },
    previous,
  )
  if (map) {
    map.wrapS = map.wrapT = THREE.RepeatWrapping
    map.repeat.set(width, depth)
    map.anisotropy = Math.min(8, Math.max(1, anisotropy))
  }
  return map
}

export function crateTexture() {
  return texture(128, (ctx, size) => {
    ctx.fillStyle = '#ae8965'
    ctx.fillRect(0, 0, size, size)
    for (let y = 24; y < size; y += 25) {
      ctx.fillStyle = '#805f48'
      ctx.fillRect(0, y, size, 2)
      ctx.fillStyle = '#bd9971'
      ctx.fillRect(0, y + 2, size, 1)
    }
    ctx.strokeStyle = '#79624d'
    ctx.lineWidth = 7
    ctx.strokeRect(3, 3, size - 6, size - 6)
    ctx.beginPath()
    ctx.moveTo(4, 4)
    ctx.lineTo(size - 4, size - 4)
    ctx.stroke()
    ctx.fillStyle = '#d7c7a2'
    ctx.fillRect(89, 16, 18, 11)
  })
}

export function waypointTexture(
  label: string,
  palette: ScenePalette,
  previous?: THREE.CanvasTexture | null,
) {
  return texture(
    96,
    (ctx, s) => {
      ctx.clearRect(0, 0, s, s)
      ctx.fillStyle = palette.colors.labelBase
      ctx.strokeStyle = palette.colors.marker
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.arc(s / 2, s / 2, s / 2 - 5, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = palette.colors.labelInk
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = 'bold 50px system-ui, sans-serif'
      ctx.fillText(label, s / 2, s / 2 + 2)
    },
    previous,
  )
}
