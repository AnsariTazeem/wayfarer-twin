import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeEvent, makeFrame, TEST_RUN_ID } from '../../test/fixtures'
import { setAppearancePreference } from '../../theme/appearance'
import { type ChartSeries, modelPlot, pixelAtTime, timeAtPixel } from './chartCanvas'
import { MissionCharts } from './MissionCharts'
import { TimeSeriesChart } from './TimeSeriesChart'

const series: readonly ChartSeries[] = [
  {
    id: 'speed',
    label: 'Velocity',
    unit: 'm/s',
    color: 'observed',
    read: (frame) => frame.velocity.v,
  },
]
const events = [makeEvent()]
const frames = [
  makeFrame(21, { t: 0 }),
  makeFrame(22, { t: 1, velocity: { v: 0.32, omega: 0 } }),
  makeFrame(23, { t: 2 }),
]
const context = {
  strokeStyle: '',
  setTransform: vi.fn(),
  arc: vi.fn(),
  fill: vi.fn(),
  clearRect: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  stroke: vi.fn(),
  fillRect: vi.fn(),
  fillText: vi.fn(),
  setLineDash: vi.fn(),
}

describe('TimeSeriesChart', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 360,
      bottom: 150,
      width: 360,
      height: 150,
      toJSON: () => ({}),
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    )
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('draws a DPR-aware canvas and captions the exact source frame', () => {
    const { container, rerender } = render(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={frames}
        frameVersion={1}
        events={events}
        timeS={1}
      />,
    )
    const canvas = container.querySelector('canvas')
    expect(canvas?.width).toBe(360 * window.devicePixelRatio)
    expect(context.setTransform).toHaveBeenCalled()
    expect(context.lineTo).toHaveBeenCalled()
    const data = screen.getByLabelText('Values at current time')
    expect(data).toHaveAttribute('data-run-id', TEST_RUN_ID)
    expect(data).toHaveAttribute('data-frame-seq', '22')
    expect(within(data).getByRole('term')).toHaveTextContent('Velocity')
    expect(within(data).getByRole('definition')).toHaveTextContent('0.32 m/s')
    const draws = context.clearRect.mock.calls.length
    rerender(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={frames}
        frameVersion={1}
        events={events}
        timeS={2}
      />,
    )
    expect(context.clearRect.mock.calls).toHaveLength(draws)
    expect(data).toHaveAttribute('data-frame-seq', '23')
  })

  it('repaints a paused chart in its new colors without seeking or losing the selected frame', () => {
    setAppearancePreference('dark')
    const seek = vi.fn()
    const { container } = render(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={frames}
        frameVersion={1}
        events={events}
        timeS={1}
        onSeek={seek}
      />,
    )
    const plot = screen.getByRole('group', { name: /Speed plot/ })
    const canvas = container.querySelector('canvas')
    const count = context.clearRect.mock.calls.length
    plot.style.setProperty('--track-observed', '#006577')
    act(() => setAppearancePreference('light'))
    expect(context.clearRect.mock.calls.length).toBeGreaterThan(count)
    expect(context.strokeStyle).toBe('#006577')
    expect(container.querySelector('canvas')).toBe(canvas)
    expect(screen.getByLabelText('Values at current time')).toHaveAttribute('data-frame-seq', '22')
    expect(seek).not.toHaveBeenCalled()
    act(() => setAppearancePreference('system'))
  })

  it('matches the three track patterns in the canvas and legend without relying on color', () => {
    const tracks: ChartSeries[] = (['observed', 'reference', 'odometry'] as const).map((color) => ({
      ...series[0],
      id: color,
      label: color,
      color,
    }))
    const { container } = render(
      <TimeSeriesChart
        title="Tracks"
        series={tracks}
        frames={frames}
        frameVersion={1}
        events={events}
        timeS={1}
      />,
    )
    expect(
      Array.from(
        container.querySelectorAll<HTMLElement>('.signal-chart__sample'),
        (swatch) => swatch.style.borderTopStyle,
      ),
    ).toEqual(['solid', 'dashed', 'dotted'])
    expect(context.setLineDash.mock.calls.slice(-3).map(([pattern]) => pattern)).toEqual([
      [],
      [5, 3],
      [1, 4],
    ])
  })

  it('seeks and inspects real replay frames from the chart coordinates', () => {
    const seek = vi.fn()
    render(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={frames}
        frameVersion={2}
        events={events}
        timeS={0}
        onSeek={seek}
      />,
    )
    const plot = screen.getByRole('group', { name: /Speed plot, arrow keys/ })
    const middleX = 43 + (360 - 43 - 12) / 2
    fireEvent.pointerMove(plot, { pointerId: 1, clientX: middleX })
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip).toHaveTextContent('Frame 22')
    expect(tooltip).toHaveTextContent('0.32 m/s')
    fireEvent.pointerDown(plot, { pointerId: 1, clientX: middleX, button: 0 })
    expect(seek).toHaveBeenLastCalledWith(1)
    fireEvent.pointerUp(plot, { pointerId: 1, clientX: 360 })
    expect(seek).toHaveBeenLastCalledWith(2)
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    fireEvent.keyDown(plot, { key: 'Enter' })
    expect(seek).toHaveBeenLastCalledWith(1)
  })

  it('keeps vertical touch scroll and pinch from seeking, while a short tap still seeks', () => {
    const seek = vi.fn()
    render(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={frames}
        frameVersion={2}
        events={events}
        timeS={0}
        onSeek={seek}
      />,
    )
    const plot = screen.getByRole('group', { name: /Speed plot/ })
    const touch = {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 1,
      button: 0,
      clientX: 120,
      clientY: 50,
    }
    fireEvent.pointerDown(plot, touch)
    expect(seek).not.toHaveBeenCalled()
    fireEvent.pointerMove(plot, { ...touch, clientX: 122, clientY: 95 })
    fireEvent.pointerUp(plot, { ...touch, clientX: 120, clientY: 98 })
    expect(seek).not.toHaveBeenCalled()

    fireEvent.pointerDown(plot, touch)
    fireEvent.pointerDown(plot, { ...touch, isPrimary: false, pointerId: 2, clientX: 200 })
    fireEvent.pointerMove(plot, { ...touch, clientX: 90 })
    fireEvent.pointerUp(plot, touch)
    expect(seek).not.toHaveBeenCalled()

    fireEvent.pointerDown(plot, touch)
    expect(seek).not.toHaveBeenCalled()
    fireEvent.pointerUp(plot, touch)
    expect(seek).toHaveBeenCalledTimes(1)
  })

  it('scrubs touch replay only after a clearly horizontal gesture', () => {
    const seek = vi.fn()
    render(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={frames}
        frameVersion={2}
        events={events}
        timeS={0}
        onSeek={seek}
      />,
    )
    const plot = screen.getByRole('group', { name: /Speed plot/ })
    const canvas = plot.querySelector('canvas')!
    const capture = vi.fn()
    canvas.setPointerCapture = capture
    const touch = {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 1,
      button: 0,
      clientX: 120,
      clientY: 50,
    }
    fireEvent.pointerDown(canvas, touch)
    fireEvent.pointerMove(canvas, { ...touch, clientX: 126, clientY: 52 })
    expect(seek).not.toHaveBeenCalled()
    fireEvent.pointerMove(canvas, { ...touch, clientX: 200, clientY: 54 })
    expect(seek).toHaveBeenCalledTimes(1)
    expect(capture).toHaveBeenCalledExactlyOnceWith(1)
    fireEvent.pointerUp(canvas, { ...touch, clientX: 360 })
    expect(seek).toHaveBeenLastCalledWith(2)
  })

  it('retains a live inspection across append snapshots and follows the tail when released', () => {
    const livePlots = (samples: typeof frames) => (
      <MissionCharts
        compact
        frames={samples}
        frameVersion={samples.at(-1)!.seq}
        events={events}
        timeS={samples.at(-1)!.t}
      />
    )
    const { container, rerender } = render(livePlots(frames))
    const tracking = screen.getByRole('group', { name: /Tracking Error plot/ })
    const clock = container.querySelector('.signal-chart__stamp')
    fireEvent.pointerMove(tracking, { pointerId: 1, clientX: 100 })
    const pointerStamp = clock?.textContent
    expect(pointerStamp).toMatch(/Inspect/)
    const appended = [...frames, makeFrame(24, { t: 3 })]
    rerender(livePlots(appended))
    expect(clock?.textContent).toBe(pointerStamp)
    fireEvent.pointerLeave(tracking, { pointerId: 1 })
    expect(clock).toHaveTextContent('Current frame T+3 s')

    fireEvent.focus(tracking)
    fireEvent.keyDown(tracking, { key: 'ArrowLeft' })
    const keyStamp = clock?.textContent
    expect(keyStamp).toMatch(/Inspect/)
    rerender(livePlots([...appended, makeFrame(25, { t: 4 })]))
    expect(clock?.textContent).toBe(keyStamp)
    fireEvent.blur(tracking)
    expect(clock).toHaveTextContent('Current frame T+4 s')

    fireEvent.focus(tracking)
    expect(clock).toHaveTextContent('Inspect')
    rerender(livePlots([makeFrame(0, { t: 0, runId: 'new-run' })]))
    expect(clock).toHaveTextContent('Current frame T+0 s')
  })

  it('shares one real sample across replay charts without seeking or repainting the canvas', () => {
    const seek = vi.fn()
    const samples = [
      frames[0],
      { ...frames[1], commanded: { ...frames[1].commanded, v: NaN } },
      frames[2],
    ]
    const { container } = render(
      <MissionCharts frames={samples} frameVersion={3} events={events} timeS={0} onSeek={seek} />,
    )
    const chart = screen.getByRole('group', { name: /Tracking Error plot/ })
    const draws = context.clearRect.mock.calls.length
    fireEvent.pointerMove(chart, { pointerId: 1, clientX: 263 })
    const tooltip = screen.getByRole('tooltip')
    expect(chart).toHaveAttribute('aria-describedby', tooltip.id)
    expect(tooltip).toHaveTextContent('Inspecting T+1 s')
    expect(tooltip).toHaveTextContent('Frame 22')
    expect(tooltip).toHaveTextContent('Actual velocity0.32 m/s')
    expect(tooltip).toHaveTextContent('Temperature31.5 °C')
    expect(tooltip).toHaveTextContent('Commanded velocityNo reading')
    const guides = Array.from(container.querySelectorAll<HTMLElement>('.signal-chart__hover'))
    expect(guides).toHaveLength(3)
    expect(guides.every((guide) => guide.dataset.frameSeq === '22')).toBe(true)
    expect(new Set(guides.map((guide) => guide.style.left)).size).toBe(1)
    for (const summary of screen.getAllByLabelText('Values at current time'))
      expect(summary).toHaveAttribute('data-frame-seq', '21')
    expect(seek).not.toHaveBeenCalled()
    expect(context.clearRect).toHaveBeenCalledTimes(draws)
    fireEvent.pointerDown(chart, { pointerId: 1, clientX: 263, button: 0 })
    fireEvent.pointerUp(chart, { pointerId: 1, clientX: 263 })
    expect(seek).toHaveBeenCalledTimes(1)
    expect(seek.mock.calls[0][0]).toBeCloseTo(((263 - 43) / (360 - 86)) * 2)
    fireEvent.pointerMove(chart, { pointerId: 1, clientX: 300 })
    fireEvent.pointerLeave(chart)
    expect(container.querySelector('.signal-chart__hover')).toBeNull()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it.each([false, true])(
    'keeps compact inspect values beside all plots, not over them (replay=%s)',
    (replay) => {
      const seek = replay ? vi.fn() : undefined
      const { container } = render(
        <MissionCharts
          compact
          frames={frames}
          frameVersion={3}
          events={events}
          timeS={0}
          onSeek={seek}
        />,
      )
      const plot = screen.getByRole('group', { name: /Velocity plot/ })
      fireEvent.pointerMove(plot, { pointerId: 1, clientX: 180 })
      const readouts = screen.getAllByLabelText('Values at inspected time')
      expect(readouts).toHaveLength(3)
      for (const readout of readouts) expect(readout).toHaveAttribute('data-frame-seq', '22')
      expect(readouts[1]).toHaveTextContent('0.32 m/s')
      expect(readouts[2]).toHaveTextContent('31.5')
      const clock = screen.getByText('Inspect').parentElement!
      expect(clock).toHaveTextContent('T+1 s')
      expect(clock.closest('figure')).toBeNull()
      expect(
        within(container)
          .getAllByRole('figure')
          .map((figure) => figure.querySelector('figcaption')?.textContent),
      ).toEqual(['Tracking Error', 'Velocity', 'Power & Thermal'])
      expect(container.querySelectorAll('.signal-chart__hover')).toHaveLength(3)
      expect(screen.queryByRole('tooltip')).toBeNull()
      expect(within(plot).queryByText(/Inspect/)).toBeNull()
      fireEvent.pointerLeave(plot)
      expect(clock).toHaveTextContent('Current frame')
      expect(clock).toHaveTextContent('T+0 s')
      for (const readout of screen.getAllByLabelText('Values at current time'))
        expect(readout).toHaveAttribute('data-frame-seq', '21')
      fireEvent.focus(plot)
      fireEvent.keyDown(plot, { key: 'ArrowRight' })
      expect(readouts[1]).toHaveAttribute('data-frame-seq', '22')
      expect(plot).toHaveAccessibleDescription(/Inspect T\+1 s.*Actual.*0.32 m\/s/)
      if (seek) {
        expect(seek).not.toHaveBeenCalled()
        fireEvent.keyDown(plot, { key: 'Enter' })
        expect(seek).toHaveBeenLastCalledWith(1)
      }
      fireEvent.keyDown(plot, { key: 'Escape' })
      expect(screen.queryByLabelText('Values at inspected time')).toBeNull()
    },
  )

  it('keeps fractional timestamps in a persistent clock outside every chart title', () => {
    const samples = frames.map((frame, index) => ({ ...frame, t: [0, 999.95, 1000.05][index] }))
    render(<MissionCharts compact frames={samples} frameVersion={3} events={[]} timeS={0} />)
    const clock = screen.getByText('Current frame').parentElement!
    const plot = screen.getByRole('group', { name: /Tracking Error plot/ })
    const captions = screen
      .getAllByRole('figure')
      .map((figure) => figure.querySelector('figcaption'))
    fireEvent.focus(plot)
    for (const label of ['T+999.95 s', 'T+1,000.05 s']) {
      fireEvent.keyDown(plot, { key: 'ArrowRight' })
      expect(clock).toHaveTextContent(label)
      expect(captions.map((caption) => caption?.textContent)).toEqual([
        'Tracking Error',
        'Velocity',
        'Power & Thermal',
      ])
    }
    fireEvent.keyDown(plot, { key: 'Escape' })
    expect(clock).toHaveTextContent('Current frame T+0 s')
  })

  it('lets keyboard focus inspect, step, commit and dismiss independently of the transport', () => {
    const seek = vi.fn()
    const { container } = render(
      <MissionCharts frames={frames} frameVersion={3} events={events} timeS={0} onSeek={seek} />,
    )
    const plot = screen.getByRole('group', { name: /Velocity plot/ })
    fireEvent.focus(plot)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Frame 21')
    // A prevented key must not reach the document playback handler as a transport command.
    expect(fireEvent.keyDown(plot, { key: 'ArrowRight' })).toBe(false)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Frame 22')
    expect(container.querySelectorAll('.signal-chart__hover[data-frame-seq="22"]')).toHaveLength(3)
    expect(seek).not.toHaveBeenCalled()
    fireEvent.keyDown(plot, { key: 'Enter' })
    expect(seek.mock.calls).toEqual([[1]])
    fireEvent.keyDown(plot, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    fireEvent.blur(plot)
    expect(container.querySelector('.signal-chart__hover')).toBeNull()
  })

  it('drops inspection when a recording is replaced or the workspace returns to live', () => {
    const seek = vi.fn()
    const data = { frames, frameVersion: 3, events, timeS: 0, onSeek: seek }
    const { container, rerender } = render(<MissionCharts {...data} />)
    const plot = screen.getByRole('group', { name: /Tracking Error plot/ })
    fireEvent.pointerMove(plot, { pointerId: 1, clientX: 263 })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Frame 22')
    rerender(<MissionCharts {...data} frames={frames.slice()} />)
    expect(container.querySelector('.signal-chart__hover')).toBeNull()
    fireEvent.pointerMove(plot, { pointerId: 1, clientX: 263 })
    rerender(<MissionCharts {...data} onSeek={undefined} />)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerMove(plot, { pointerId: 1, clientX: 263 })
    expect(container.querySelectorAll('.signal-chart__hover')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).not.toHaveTextContent('Battery charge')
    expect(seek).not.toHaveBeenCalled()
  })

  it('renders honest empty states and live remains nonseekable', () => {
    const { rerender } = render(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={[]}
        frameVersion={0}
        events={events}
        timeS={null}
      />,
    )
    expect(screen.getByText('No telemetry yet')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Speed plot' })).not.toBeInTheDocument()
    rerender(
      <TimeSeriesChart
        title="Speed"
        series={series}
        frames={frames}
        frameVersion={1}
        events={events}
        timeS={0}
      />,
    )
    const live = screen.getByRole('group', { name: 'Speed plot' })
    expect(live).not.toHaveAttribute('tabindex')
  })

  it('lists instrument channels without invented values or plots until frames arrive', () => {
    const data = { frameVersion: 0, events: [], timeS: null }
    const { rerender } = render(<MissionCharts {...data} frames={[]} />)
    const channels = screen.getByRole('list', { name: 'Available signal plots' })
    expect(within(channels).getAllByRole('listitem')).toHaveLength(3)
    expect(channels).toHaveTextContent('Power & Thermal')
    expect(screen.queryByRole('figure')).toBeNull()
    expect(screen.queryByLabelText('Values at current time')).toBeNull()
    rerender(<MissionCharts {...data} frameVersion={1} frames={frames} />)
    expect(screen.queryByRole('list', { name: 'Available signal plots' })).toBeNull()
    expect(screen.getAllByRole('figure')).toHaveLength(3)
  })

  it('renders three proper mission charts and updates a mutable live buffer via frameVersion', () => {
    const buffer = [frames[0]]
    const { rerender } = render(
      <MissionCharts frames={buffer} frameVersion={1} events={events} timeS={0} />,
    )
    const titles = screen.getAllByRole('figure').map((ref) => ref.getAttribute('aria-labelledby'))
    expect(titles).toHaveLength(3)
    buffer.push(frames[1])
    rerender(<MissionCharts frames={buffer} frameVersion={2} events={events} timeS={1} />)
    const velocity = screen.getByRole('figure', { name: 'Velocity' })
    expect(within(velocity).getByLabelText('Values at current time')).toHaveAttribute(
      'data-frame-seq',
      '22',
    )
    expect(context.fillText).toHaveBeenCalledWith('Warning', expect.any(Number), expect.any(Number))
    expect(context.fillText).toHaveBeenCalledWith('Derate', expect.any(Number), expect.any(Number))
  })
})

describe('chart model', () => {
  it('breaks line segments across missing telemetry and refuses markers from other runs', () => {
    const rows = [frames[0], { ...frames[1], velocity: { v: NaN, omega: 0 } }, frames[2]]
    const local = makeEvent({ t: 1 })
    const plot = modelPlot(rows, series, [local, makeEvent({ t: 1, runId: 'other' })], [])
    expect(plot.series[0].dots).toEqual([
      { t: 0, v: 0.45, gap: true },
      { t: 2, v: 0.45, gap: true },
    ])
    expect(plot.events).toEqual([local])
    expect(timeAtPixel(pixelAtTime(1, 360, plot), 360, plot)).toBe(1)
  })
})
