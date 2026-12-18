import type { LucideIcon } from 'lucide-react'
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react'

import { signalNumber } from './signalNumber'
import { useAppearance } from '../../theme/appearance'
import { useChartInspection, type ChartInspection } from './useChartInspection'
import { nearestIndexByTime } from '../../lib/chartMath'
import { indexAtOrBefore } from '../../replay/replaySource'
import type { Event, TelemetryFrame } from '../../types/generated'
import {
  type Axis,
  type ChartSeries,
  type Threshold,
  chartPalette,
  drawPlot,
  modelPlot,
  pixelAtTime,
  plotWidth,
  seriesDash,
  timeAtPixel,
  validReading,
} from './chartCanvas'

export type { ChartSeries, Threshold } from './chartCanvas'

export interface SeriesChartData {
  frames: readonly TelemetryFrame[]
  frameVersion: number
  events: readonly Event[]
  timeS: number | null
  /** Optional exact frame already selected by the shared playback scope. */
  displayFrame?: TelemetryFrame | null
  onSeek?: (seconds: number) => void
}

interface TimeSeriesChartProps extends SeriesChartData {
  compact?: boolean
  inspection?: ChartInspection
  clockId?: string
  tooltipSeries?: readonly ChartSeries[]
  title: string
  icon?: LucideIcon
  series: readonly ChartSeries[]
  thresholds?: readonly Threshold[]
  include?: Partial<Record<Axis, readonly [number, number]>>
}

const NO_THRESHOLDS: readonly Threshold[] = []
const REPLAY_REDRAW_MS = 1000 / 30
const DRAG_SEEK_MS = 100
const TOUCH_SLOP = 10

function reading(value: number | null | undefined, unit: string) {
  return validReading(value) ? signalNumber.format(value) + ' ' + unit : 'No reading'
}

/** Render the plot only on data, appearance or size changes; the shared playhead is a cheap DOM overlay. */
export function TimeSeriesChart({
  title,
  compact = false,
  icon: Icon,
  series,
  inspection,
  clockId,
  tooltipSeries = series,
  thresholds = NO_THRESHOLDS,
  include,
  frames,
  frameVersion,
  events,
  timeS,
  displayFrame,
  onSeek,
}: TimeSeriesChartProps) {
  const titleId = useId()
  const { resolved } = useAppearance()
  const replaying = !!onSeek
  const canInspectByKey = replaying || compact
  const area = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const cursor = useRef<HTMLDivElement>(null)
  const cursorInput = useRef<{
    time: number | null
    plot: ReturnType<typeof modelPlot>
    replay: boolean
  } | null>(null)
  const drawRef = useRef<(() => void) | null>(null)
  const cursorRaf = useRef<number | null>(null)
  const lastCursorAt = useRef(-Infinity)
  const activePointer = useRef<{ id: number; kind: string; target: Element } | null>(null)
  const pendingTouch = useRef<{ id: number; x: number; y: number } | null>(null)
  const lastDragAt = useRef(-Infinity)
  const lastSeekTime = useRef<number | null>(null)
  const localInspection = useChartInspection(frames, replaying)
  const { selection, show, clear } = inspection ?? localInspection
  const inspected = selection?.frame
  const ownsInspection = selection?.owner === titleId
  const tooltipId = titleId + '-inspection'

  // Append-only live buffers may retain identity while their revision advances.
  const plot = useMemo(() => {
    // frameVersion is a redraw signal even when frames retains its object identity.
    void frameVersion
    return modelPlot(frames, series, events, thresholds, include)
  }, [frames, frameVersion, series, events, thresholds, include])

  function syncCursor() {
    const node = cursor.current
    const parent = area.current
    const input = cursorInput.current
    if (!node || !parent || !input) return
    const { time, plot } = input
    node.hidden = time === null || !Number.isFinite(time) || time < plot.first || time > plot.end
    if (!node.hidden && time !== null) {
      const width = parent.getBoundingClientRect().width || parent.clientWidth
      node.style.transform = 'translateX(' + Math.round(pixelAtTime(time, width, plot)) + 'px)'
    }
  }

  useLayoutEffect(() => {
    cursorInput.current = { time: timeS, plot, replay: replaying }
    if (cursorRaf.current !== null) return
    const paintCursor = (now: number) => {
      if (now - lastCursorAt.current < REPLAY_REDRAW_MS - 1) {
        cursorRaf.current = requestAnimationFrame(paintCursor)
        return
      }
      cursorRaf.current = null
      lastCursorAt.current = now
      syncCursor()
    }
    cursorRaf.current = requestAnimationFrame(paintCursor)
  }, [timeS, plot, replaying])

  useEffect(() => {
    return () => {
      if (cursorRaf.current !== null) cancelAnimationFrame(cursorRaf.current)
      cursorRaf.current = null
    }
  }, [])

  useLayoutEffect(() => {
    drawRef.current?.()
  }, [plot, replaying])

  useLayoutEffect(() => {
    const parent = area.current
    const surface = canvas.current
    if (!parent || !surface) return
    const context = surface.getContext('2d')
    if (!context) return
    const palette = chartPalette(parent)
    const draw = () => {
      const { width, height } = parent.getBoundingClientRect()
      if (width < 1 || height < 1) return
      const ratio = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
      const px = Math.round(width * ratio)
      const py = Math.round(height * ratio)
      if (surface.width !== px) surface.width = px
      if (surface.height !== py) surface.height = py
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      const current = cursorInput.current
      if (current) drawPlot(context, current.plot, width, height, palette, !current.replay, compact)
      syncCursor()
    }
    drawRef.current = draw
    draw()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(draw)
    observer?.observe(parent)
    if (!observer) window.addEventListener('resize', draw)
    return () => {
      drawRef.current = null
      observer?.disconnect()
      if (!observer) window.removeEventListener('resize', draw)
    }
  }, [plot.empty, resolved, compact])

  const pointerTime = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return timeAtPixel(event.clientX - rect.left, rect.width, plot)
  }

  function seekPoint(event: PointerEvent<HTMLDivElement>) {
    const time = pointerTime(event)
    if (time === lastSeekTime.current) return
    lastSeekTime.current = time
    onSeek?.(time)
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (activePointer.current?.id === event.pointerId && onSeek) {
      const now = performance.now()
      if (now - lastDragAt.current >= DRAG_SEEK_MS) {
        lastDragAt.current = now
        seekPoint(event)
      }
      return
    }
    if (event.pointerType === 'touch') {
      const pending = pendingTouch.current
      if (!pending || pending.id !== event.pointerId) return
      const dx = Math.abs(event.clientX - pending.x)
      const dy = Math.abs(event.clientY - pending.y)
      if (dy > TOUCH_SLOP && dy >= dx) pendingTouch.current = null
      else if (dx > TOUCH_SLOP && dx > dy * 1.2) {
        pendingTouch.current = null
        beginSeek(event)
      }
      return
    }
    // Match the recorded sample a continuous seek would display, not a future reading.
    const time = pointerTime(event)
    show(
      titleId,
      replaying ? indexAtOrBefore(frames, time) : nearestIndexByTime(frames, time),
      'pointer',
    )
  }

  function beginSeek(event: PointerEvent<HTMLDivElement>) {
    if (!onSeek || activePointer.current !== null) return
    // Keep an existing implicit touch capture on its original target.
    const target =
      event.pointerType === 'touch' && event.target instanceof Element
        ? event.target
        : event.currentTarget
    activePointer.current = { id: event.pointerId, kind: event.pointerType, target }
    lastDragAt.current = performance.now()
    clear(titleId)
    lastSeekTime.current = null
    target.setPointerCapture?.(event.pointerId)
    seekPoint(event)
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!onSeek || event.button !== 0) return
    if (event.pointerType === 'touch') {
      // Do not move the playhead when a visitor starts scrolling or pinching on the plot.
      if (!event.isPrimary) {
        pendingTouch.current = null
        const active = activePointer.current
        if (active?.kind === 'touch') {
          activePointer.current = null
          if (active.target.hasPointerCapture?.(active.id))
            active.target.releasePointerCapture(active.id)
        }
        return
      }
      if (!activePointer.current) {
        pendingTouch.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      }
      return
    }
    beginSeek(event)
  }

  function clearDrag(event: PointerEvent<HTMLDivElement>) {
    if (pendingTouch.current?.id === event.pointerId) pendingTouch.current = null
    if (activePointer.current?.id === event.pointerId) {
      activePointer.current = null
      lastSeekTime.current = null
    }
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const pending = pendingTouch.current
    if (pending?.id === event.pointerId) {
      pendingTouch.current = null
      if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) <= TOUCH_SLOP) {
        clear(titleId)
        lastSeekTime.current = null
        seekPoint(event)
      }
    } else if (activePointer.current?.id === event.pointerId) {
      seekPoint(event)
      clearDrag(event)
    }
  }

  function seekByKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape' && ownsInspection) {
      event.preventDefault()
      clear(titleId)
      return
    }
    if (!canInspectByKey) return
    const time = (ownsInspection ? inspected?.t : null) ?? displayFrame?.t ?? timeS ?? plot.first
    if (event.key === 'Enter' && onSeek) {
      event.preventDefault()
      const target = frames[nearestIndexByTime(frames, time)]
      if (target) onSeek(target.t)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const direction = event.key === 'ArrowLeft' ? -1 : 1
      const base = nearestIndexByTime(frames, time)
      const next = event.shiftKey
        ? nearestIndexByTime(frames, time + direction * 5)
        : Math.max(0, Math.min(frames.length - 1, base + direction))
      show(titleId, next, 'keyboard')
    }
  }

  const currentFrame =
    displayFrame !== undefined
      ? displayFrame
      : timeS === null
        ? undefined
        : frames[nearestIndexByTime(frames, timeS)]
  const inlineInspection = compact ? inspected : undefined
  const chosen = inlineInspection ?? currentFrame
  const relative =
    inspected && plot.last > plot.first ? (inspected.t - plot.first) / (plot.last - plot.first) : 0
  const inspectRatio = inspected ? (inspected.t - plot.first) / (plot.end - plot.first) : 0
  const margins = plotWidth(0, !!plot.right)
  const hoverX =
    'calc(' +
    inspectRatio * 100 +
    '% + ' +
    (margins.left - inspectRatio * (margins.left + margins.right)) +
    'px)'
  const tooltipSide = relative > 0.5 ? { left: '0.5rem' } : { right: '0.5rem' }

  return (
    <figure className="signal-chart" aria-labelledby={titleId}>
      <figcaption>
        {Icon && <Icon aria-hidden="true" strokeWidth={1.75} />}
        <span id={titleId}>{title}</span>
      </figcaption>
      <dl
        className="signal-chart__summary"
        id={titleId + '-readings'}
        aria-label={inlineInspection ? 'Values at inspected time' : 'Values at current time'}
        aria-live={
          compact && ownsInspection && selection.input === 'keyboard' ? 'polite' : undefined
        }
        data-frame-seq={chosen?.seq}
        data-run-id={chosen?.runId}
      >
        {series.map((line) => {
          const [dash] = seriesDash(line)
          const value = chosen ? line.read(chosen) : undefined
          return (
            <div key={line.id} className="signal-chart__reading">
              <dt
                aria-label={compact && line.shortLabel ? line.label : undefined}
                title={compact ? line.label : undefined}
              >
                <span
                  className={'signal-chart__sample signal-chart__' + line.color}
                  style={{
                    borderTopStyle: dash === 1 ? 'dotted' : dash ? 'dashed' : 'solid',
                  }}
                  aria-hidden="true"
                />
                {compact ? (line.shortLabel ?? line.label) : line.label}
              </dt>
              <dd data-missing={!validReading(value)}>{reading(value, line.unit)}</dd>
            </div>
          )
        })}
      </dl>
      {plot.empty ? (
        <p className="signal-chart__empty">
          {frames.length ? 'No valid readings' : 'No telemetry yet'}
        </p>
      ) : (
        <div
          className={'signal-chart__plot' + (onSeek ? ' signal-chart__plot--seek' : '')}
          ref={area}
          tabIndex={canInspectByKey ? 0 : undefined}
          role="group"
          aria-label={
            title +
            ' plot' +
            (onSeek
              ? ', arrow keys select time, Enter seeks'
              : compact
                ? ', arrow keys inspect'
                : '')
          }
          onPointerMove={pointerMove}
          onPointerDown={pointerDown}
          onPointerUp={pointerUp}
          onLostPointerCapture={clearDrag}
          onPointerCancel={clearDrag}
          onPointerLeave={() => clear(titleId, 'pointer')}
          onFocus={() => {
            if (canInspectByKey && activePointer.current === null)
              show(
                titleId,
                nearestIndexByTime(frames, displayFrame?.t ?? timeS ?? plot.first),
                'keyboard',
              )
          }}
          onBlur={() => clear(titleId, 'keyboard')}
          aria-describedby={
            ownsInspection
              ? compact
                ? [clockId, titleId + '-readings'].filter(Boolean).join(' ')
                : tooltipId
              : undefined
          }
          onKeyDown={seekByKey}
        >
          <canvas ref={canvas} aria-hidden="true" />
          <div ref={cursor} className="signal-chart__cursor" aria-hidden="true" hidden />
          {inspected && (
            <div
              className="signal-chart__hover"
              aria-hidden="true"
              data-frame-seq={inspected.seq}
              style={{ left: hoverX }}
            />
          )}
          {!compact && inspected && ownsInspection && (
            <div
              id={tooltipId}
              className="signal-chart__tooltip"
              role="tooltip"
              aria-live={selection.input === 'keyboard' ? 'polite' : undefined}
              style={tooltipSide}
              data-frame-seq={inspected.seq}
              data-run-id={inspected.runId}
            >
              <span className="signal-chart__inspection-time">
                {'Inspecting T+' + signalNumber.format(inspected.t) + ' s · Frame ' + inspected.seq}
              </span>
              <dl>
                {tooltipSeries.map((line) => {
                  const value = line.read(inspected)
                  return (
                    <div key={line.id}>
                      <dt>{line.label}</dt>
                      <dd data-missing={!validReading(value)}>{reading(value, line.unit)}</dd>
                    </div>
                  )
                })}
              </dl>
            </div>
          )}
        </div>
      )}
    </figure>
  )
}
