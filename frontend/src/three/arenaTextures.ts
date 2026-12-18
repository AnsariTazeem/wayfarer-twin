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
