import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useRef,
  useState,
} from 'react'

import type { TwinStage } from '../three/TwinStage'

type Point = { x: number; y: number }
type Drag = Point & { id: number; target: Element }

const PAN_STEP = 32
const DIRECTIONS: Record<string, Point> = {
  ArrowLeft: { x: PAN_STEP, y: 0 },
  ArrowRight: { x: -PAN_STEP, y: 0 },
  ArrowUp: { x: 0, y: PAN_STEP },
  ArrowDown: { x: 0, y: -PAN_STEP },
}

/** The canvas keeps its viewing angle. Inspection only enlarges or slides the frame. */
export function useArenaInspection(stage: RefObject<TwinStage | null>) {
  const [zoomed, setZoomed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const drag = useRef<Drag | null>(null)

  const endDrag = () => {
    const active = drag.current
    if (!active) return
    drag.current = null
    if (active.target.hasPointerCapture?.(active.id)) active.target.releasePointerCapture(active.id)
    setDragging(false)
  }
  const setZoom = (next: boolean, anchor?: Point) => {
    if (!stage.current) return
    endDrag()
    stage.current.setInspectionZoom(next, anchor)
    setZoomed(next)
  }
  const doubleClick = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    const anchor =
      rect.width && rect.height
        ? {
            x: (event.clientX - rect.left) / rect.width,
            y: (event.clientY - rect.top) / rect.height,
          }
        : undefined
    setZoom(!zoomed, zoomed ? undefined : anchor)
  }
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!zoomed || !event.isPrimary || event.button !== 0 || drag.current) return
    const target = event.target
    if (!(target instanceof Element)) return
    // Capturing on the actual canvas keeps a subsequent double-click on the same target.
    target.setPointerCapture?.(event.pointerId)
    event.currentTarget.focus({ preventScroll: true })
    drag.current = { id: event.pointerId, target, x: event.clientX, y: event.clientY }
    setDragging(true)
  }
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const active = drag.current
    if (!active || active.id !== event.pointerId) return
    const dx = event.clientX - active.x
    const dy = event.clientY - active.y
    active.x = event.clientX
    active.y = event.clientY
    if (dx || dy) stage.current?.panInspection(dx, dy)
  }
  const onPointerEnd = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.id === event.pointerId) endDrag()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const direction = DIRECTIONS[event.key]
    if (event.key === 'Enter' || (zoomed && event.key === 'Escape')) {
      event.preventDefault()
      if (!event.repeat) setZoom(event.key === 'Enter' && !zoomed)
    } else if (zoomed && direction) {
      event.preventDefault()
      stage.current?.panInspection(direction.x, direction.y)
    }
  }
  return {
    zoomed,
    setZoom,
    surfaceProps: {
      'data-inspection': zoomed ? (dragging ? 'dragging' : 'zoomed') : 'fit',
      onDoubleClick: doubleClick,
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onLostPointerCapture: onPointerEnd,
      onKeyDown,
    },
  }
}
