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
type Contact = Point & { id: number; time: number }
type Tap = Point & { time: number }

const TOUCH_TAP_MS = 325
const TOUCH_TAP_SLOP = 10
const DOUBLE_TAP_SLOP = 26
const within = (a: Point, b: Point, pixels: number) => Math.hypot(a.x - b.x, a.y - b.y) <= pixels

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
  const contact = useRef<Contact | null>(null)
  const lastTap = useRef<Tap | null>(null)
  const lastDoubleTap = useRef<Tap | null>(null)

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
  const toggleAt = (target: HTMLElement, clientX: number, clientY: number) => {
    const rect = target.getBoundingClientRect()
    const anchor =
      rect.width && rect.height
        ? { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height }
        : undefined
    setZoom(!zoomed, zoomed ? undefined : anchor)
  }
  const doubleClick = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const tap = lastDoubleTap.current
    // Some browsers also synthesize dblclick after a pair of touch pointerups.
    if (
      tap &&
      performance.now() - tap.time <= TOUCH_TAP_MS &&
      within(tap, { x: event.clientX, y: event.clientY }, DOUBLE_TAP_SLOP)
    )
      return
    toggleAt(event.currentTarget, event.clientX, event.clientY)
  }
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') {
      if (!event.isPrimary) {
        contact.current = null
        lastTap.current = null
        endDrag()
        return
      }
      contact.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        time: performance.now(),
      }
    }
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
    const pointer = contact.current
    if (
      pointer?.id === event.pointerId &&
      !within(pointer, { x: event.clientX, y: event.clientY }, TOUCH_TAP_SLOP)
    ) {
      contact.current = null
      lastTap.current = null
    }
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
  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    onPointerEnd(event)
    const pointer = contact.current
    if (!pointer || pointer.id !== event.pointerId) return
    contact.current = null
    const tap = { x: event.clientX, y: event.clientY, time: performance.now() }
    const previous = lastTap.current
    if (tap.time - pointer.time > TOUCH_TAP_MS || !within(tap, pointer, TOUCH_TAP_SLOP)) {
      lastTap.current = null
      return
    }
    if (
      previous &&
      tap.time - previous.time <= TOUCH_TAP_MS &&
      within(tap, previous, DOUBLE_TAP_SLOP)
    ) {
      lastTap.current = null
      lastDoubleTap.current = tap
      toggleAt(event.currentTarget, tap.x, tap.y)
    } else lastTap.current = tap
  }
  const onPointerCancel = (event: PointerEvent<HTMLElement>) => {
    onPointerEnd(event)
    if (contact.current?.id === event.pointerId) contact.current = null
    if (event.pointerType === 'touch') lastTap.current = null
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const direction = DIRECTIONS[event.key]
    const toggleKey = event.key === 'Enter' || event.key === ' '
    if (toggleKey || (zoomed && event.key === 'Escape')) {
      event.preventDefault()
      if (!event.repeat) setZoom(toggleKey && !zoomed)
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
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture: onPointerEnd,
      onKeyDown,
    },
  }
}
