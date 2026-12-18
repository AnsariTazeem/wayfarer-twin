import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { groupTimelineEvents, timelineEvents } from '../replay/eventMarkers'
import { makeReplaySource } from '../replay/replaySource'
import { createReplayStore } from '../replay/replayStore'
import { makeEvent, makeFramesResponse, makeRunDetail, TEST_RUN_ID } from '../test/fixtures'
import type { Event } from '../types/generated'
import { PlaybackBar } from './PlaybackBar'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const events = [
  makeEvent({ eventSeq: 3, t: 0.3, message: 'Motion' }),
  makeEvent({ eventSeq: 2, t: 0.2, message: 'Target reached' }),
  makeEvent({ eventSeq: 0, t: 0, message: 'Started' }),
  makeEvent({ eventSeq: 1, t: 0.2, severity: 'warning', message: 'Low traction' }),
  makeEvent({ eventSeq: 4, t: 1, message: 'Finished' }),
]

function archive(records: Event[] = events) {
  return makeReplaySource(makeRunDetail({ events: records }), makeFramesResponse())
}

function mount(records = events, onSelectEvent?: (event: Event) => void) {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
  const replay = createReplayStore()
  replay.load(archive(records))
  const view = render(
    <PlaybackBar replay={replay} state={replay.getSnapshot()} onSelectEvent={onSelectEvent} />,
  )
  return { replay, ...view }
}

it('orders ties, rejects foreign and non-seekable events, and groups according to target spacing', () => {
  const valid = timelineEvents(
    [
      ...events,
      makeEvent({ runId: 'other', t: 0.25 }),
      makeEvent({ t: NaN }),
      makeEvent({ t: Infinity }),
      makeEvent({ t: -1 }),
      makeEvent({ t: 2 }),
    ],
    TEST_RUN_ID,
    1,
  )
  expect(valid.map((e) => e.eventSeq)).toEqual([0, 1, 2, 3, 4])
  expect(timelineEvents(events, TEST_RUN_ID, 0)).toEqual([])
  for (const width of [0, 80, 400, 1260]) {
    const groups = groupTimelineEvents(valid, 1, width)
    expect(groups.flatMap((g) => g.events)).toEqual(valid)
    for (let i = 1; i < groups.length; i++) {
      expect((groups[i].position - groups[i - 1].position) * width).toBeGreaterThanOrEqual(48)
    }
  }
  expect(groupTimelineEvents(valid, 1, 400).map((g) => g.events.length)).toEqual([1, 3, 1])
})

it('offers focus and pointer inspection without moving time; an explicit single mark seeks and pauses', () => {
  const { replay } = mount()
  const group = within(screen.getByRole('group', { name: 'Timeline events' }))
  const first = group.getByRole('button', { name: /Seek to Started, T\+0.00 s/u })
  const last = group.getByRole('button', { name: /Seek to Finished, T\+1.00 s/u })
  act(() => first.focus())
  fireEvent.pointerEnter(last)
  fireEvent.keyDown(first, { key: 'End' })
  expect(last).toHaveFocus()
  expect(replay.getSnapshot()).toMatchObject({ playing: true, playheadS: 0 })
  fireEvent.click(last)
  expect(replay.getSnapshot()).toMatchObject({ playing: false, playheadS: 1 })
})

it('opens a grouped mark without seeking and focuses its first chronological member in the complete list', () => {
  const select = vi.fn()
  const { replay, rerender } = mount(events, select)
  const mark = screen.getByRole('button', { name: /Show 3 events at T\+0.20 s to T\+0.30 s/u })
  fireEvent.click(mark)
  const list = within(screen.getByRole('list', { name: 'Replay timeline event list' }))
  const rows = list.getAllByRole('button')
  expect(rows).toHaveLength(5)
  expect(rows[1]).toHaveAccessibleName('Seek to Low traction, T+0.20 s, warning')
  expect(rows[1]).toHaveFocus()
  expect(select).not.toHaveBeenCalled()
  fireEvent.keyDown(rows[1], { key: 'ArrowDown' })
  expect(rows[2]).toHaveFocus()
  fireEvent.click(rows[2])
  expect(select).toHaveBeenCalledExactlyOnceWith(events[1])
  expect(replay.getSnapshot()).toMatchObject({ playing: true, playheadS: 0 })
  rerender(
    <PlaybackBar
      replay={replay}
      state={replay.getSnapshot()}
      onSelectEvent={select}
      selectedEventSeq={2}
    />,
  )
  expect(rows[2]).toHaveAttribute('aria-current', 'true')
  expect(rows[1]).not.toHaveAttribute('aria-current')
  fireEvent.keyDown(rows[2], { key: 'Escape' })
  expect(mark).toHaveFocus()
  expect(screen.queryByRole('list', { name: 'Replay timeline event list' })).not.toBeInTheDocument()
})

it('does not apply old marker actions to a replaced source, and discards its open event list', () => {
  const select = vi.fn()
  const { replay, rerender } = mount(events, select)
  fireEvent.click(screen.getByRole('button', { name: /Event list/u }))
  const oldRow = within(screen.getByRole('list')).getByRole('button', { name: /Target reached/u })
  const next = archive([makeEvent({ message: 'New run' })])
  replay.load(
    {
      ...next,
      runId: 'another',
      detail: {
        ...next.detail,
        id: 'another',
        events: next.detail.events.map((e) => ({ ...e, runId: 'another' })),
      },
    },
    false,
  )
  fireEvent.click(oldRow)
  expect(select).not.toHaveBeenCalled()
  rerender(<PlaybackBar replay={replay} state={replay.getSnapshot()} onSelectEvent={select} />)
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Seek to New run/u })).toBeInTheDocument()
  replay.load({ ...next, frames: [] })
  rerender(<PlaybackBar replay={replay} state={replay.getSnapshot()} />)
  expect(screen.queryByRole('group', { name: 'Timeline events' })).not.toBeInTheDocument()
})

it('keeps scrubbing and explicit event selection separate', () => {
  const select = vi.fn()
  const { replay } = mount(events, select)
  expect(screen.queryByRole('button', { name: /^(Play|Pause)$/u })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Next frame' })).toBeEnabled()
  fireEvent.change(screen.getByRole('slider', { name: 'Replay timeline' }), {
    target: { value: 0.4 },
  })
  expect(replay.getSnapshot()).toMatchObject({ playing: true, playheadS: 0.4 })
  expect(select).not.toHaveBeenCalled()
})

it('browses the event list on hover without seeking and dismisses on leave or Escape', () => {
  vi.useFakeTimers()
  const select = vi.fn()
  const { replay } = mount(events, select)
  const toggle = screen.getByRole('button', { name: /Event list \(/u })
  fireEvent.pointerOver(toggle, { pointerType: 'mouse' })
  const list = screen.getByRole('list', { name: 'Replay timeline event list' })
  fireEvent.pointerOut(toggle, { pointerType: 'mouse', relatedTarget: list.parentElement })
  act(() => vi.advanceTimersByTime(150))
  expect(list).toBeInTheDocument()
  expect(list.contains(document.activeElement)).toBe(false)
  fireEvent.wheel(list, { deltaY: 60 })
  expect(select).not.toHaveBeenCalled()
  expect(replay.getSnapshot()).toMatchObject({ playing: true, playheadS: 0 })

  fireEvent.keyDown(document.body, { key: 'Escape' })
  fireEvent.pointerMove(toggle, { pointerType: 'mouse' })
  expect(list).not.toBeInTheDocument()
  fireEvent.pointerOut(toggle, { pointerType: 'mouse', relatedTarget: document.body })
  fireEvent.pointerOver(toggle, { pointerType: 'mouse', relatedTarget: document.body })
  fireEvent.pointerOut(screen.getByRole('list'), {
    pointerType: 'mouse',
    relatedTarget: document.body,
  })
  act(() => vi.advanceTimersByTime(150))
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
})

it('toggles the hover-open Event list without seeking or reopening under a stationary pointer', () => {
  vi.useFakeTimers()
  const select = vi.fn()
  const { replay } = mount(events, select)
  const toggle = screen.getByRole('button', { name: /Event list/u })
  const click = () => {
    fireEvent.pointerDown(toggle, { pointerType: 'mouse' })
    fireEvent.click(toggle, { detail: 1 })
  }
  fireEvent.pointerOver(toggle, { pointerType: 'mouse' })
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  click()
  fireEvent.pointerMove(toggle, { pointerType: 'mouse' })
  act(() => vi.advanceTimersByTime(200))
  expect(toggle).toHaveAttribute('aria-expanded', 'false')

  click()
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  fireEvent.pointerOut(toggle, { pointerType: 'mouse', relatedTarget: document.body })
  act(() => vi.advanceTimersByTime(110))
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  fireEvent.pointerOver(toggle, { pointerType: 'mouse', relatedTarget: document.body })
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(replay.getSnapshot()).toMatchObject({ playheadS: 0, playing: true })
  expect(select).not.toHaveBeenCalled()
})

it('changes playback speed only when an option is chosen and keeps touch event access', () => {
  const { replay } = mount()
  const rate = screen.getByRole('combobox', { name: 'Playback speed' })
  fireEvent.pointerOver(rate, { pointerType: 'mouse' })
  const choices = within(screen.getByRole('listbox', { name: 'Playback speed' }))
  expect(replay.getSnapshot()).toMatchObject({ speed: 1, playheadS: 0 })
  fireEvent.click(choices.getByRole('option', { name: '4x' }))
  expect(replay.getSnapshot()).toMatchObject({ speed: 4, playheadS: 0, playing: true })

  const toggle = screen.getByRole('button', { name: /Event list \(/u })
  fireEvent.pointerOver(toggle, { pointerType: 'touch' })
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
  fireEvent.click(toggle, { detail: 1 })
  expect(screen.getByRole('list', { name: 'Replay timeline event list' })).toBeInTheDocument()
})

it('keeps only one replay popup open across keyboard and pointer interaction', () => {
  const { replay } = mount()
  const rate = screen.getByRole('combobox', { name: 'Playback speed' })
  const toggle = screen.getByRole('button', { name: /Event list \(/u })
  fireEvent.click(toggle)
  expect(screen.getByRole('list')).toBeInTheDocument()
  fireEvent.pointerOver(rate, { pointerType: 'mouse' })
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
  expect(screen.getByRole('listbox')).toBeInTheDocument()

  fireEvent.keyDown(rate, { key: 'ArrowDown' })
  fireEvent.pointerOver(toggle, { pointerType: 'mouse' })
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(screen.getByRole('list')).toBeInTheDocument()
  expect(replay.getSnapshot()).toMatchObject({ speed: 1, playheadS: 0, playing: true })
})
