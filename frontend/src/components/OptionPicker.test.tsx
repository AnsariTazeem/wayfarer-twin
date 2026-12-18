import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OptionPicker } from './OptionPicker'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const options = ['Nominal patrol', 'Blocked route', 'Wheel slip'].map((label, index) => ({
  value: String(index),
  label,
}))
const view = (onChange = vi.fn(), disabled = false) => (
  <OptionPicker
    label="Scenario"
    options={options}
    value="0"
    disabled={disabled}
    onChange={onChange}
  />
)

it('reveals on mouse hover alone and keeps the menu open across the trigger bridge', () => {
  vi.useFakeTimers()
  const commit = vi.fn()
  render(view(commit))
  const trigger = screen.getByRole('combobox', { name: 'Scenario' })
  expect(fireEvent.wheel(trigger, { deltaY: 40, cancelable: true })).toBe(true)
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  fireEvent.pointerOver(trigger, { pointerType: 'mouse' })
  const list = screen.getByRole('listbox', { name: 'Scenario' })
  expect(trigger).not.toHaveFocus()
  expect(
    within(list).getByRole('option', { name: 'Nominal patrol', selected: true }),
  ).toBeInTheDocument()
  fireEvent.pointerOut(trigger, { pointerType: 'mouse', relatedTarget: list.parentElement })
  act(() => vi.advanceTimersByTime(150))
  expect(list).toBeInTheDocument()
  fireEvent.wheel(list, { deltaY: 100 })
  expect(commit).not.toHaveBeenCalled()
  fireEvent.click(within(list).getByRole('option', { name: 'Wheel slip' }))
  expect(commit).toHaveBeenCalledExactlyOnceWith('2')
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
})

it('closes a hover-open picker on trigger click and stays closed until re-entry or another click', () => {
  vi.useFakeTimers()
  const commit = vi.fn()
  render(view(commit))
  const trigger = screen.getByRole('combobox')
  const click = () => {
    fireEvent.pointerDown(trigger, { pointerType: 'mouse' })
    fireEvent.click(trigger, { detail: 1 })
  }
  fireEvent.pointerOver(trigger, { pointerType: 'mouse' })
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  click()
  fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
  act(() => vi.advanceTimersByTime(200))
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(trigger).toHaveValue('0')

  click()
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  fireEvent.pointerOut(trigger, { pointerType: 'mouse', relatedTarget: document.body })
  act(() => vi.advanceTimersByTime(110))
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  fireEvent.pointerOver(trigger, { pointerType: 'mouse', relatedTarget: document.body })
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  expect(commit).not.toHaveBeenCalled()
})

it('closes hover on pointer departure or Escape without reopening on mouse movement', () => {
  vi.useFakeTimers()
  render(view())
  const trigger = screen.getByRole('combobox')
  fireEvent.pointerOver(trigger, { pointerType: 'mouse' })
  fireEvent.keyDown(document.body, { key: 'Escape' })
  fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  fireEvent.pointerOut(trigger, { pointerType: 'mouse', relatedTarget: document.body })
  fireEvent.pointerOver(trigger, { pointerType: 'mouse', relatedTarget: document.body })
  const menu = screen.getByRole('listbox')
  fireEvent.pointerOut(menu, { pointerType: 'mouse', relatedTarget: document.body })
  act(() => vi.advanceTimersByTime(110))
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
})

it('opens only one picker even when moving from keyboard to mouse', () => {
  render(
    <div>
      {view()}
      <OptionPicker
        label="Speed"
        options={options}
        value="0"
        disabled={false}
        onChange={() => {}}
      />
    </div>,
  )
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Scenario' }), { key: 'Enter' })
  expect(screen.getByRole('listbox', { name: 'Scenario' })).toBeInTheDocument()
  fireEvent.pointerOver(screen.getByRole('combobox', { name: 'Speed' }), { pointerType: 'mouse' })
  expect(screen.queryByRole('listbox', { name: 'Scenario' })).not.toBeInTheDocument()
  expect(screen.getByRole('listbox', { name: 'Speed' })).toBeInTheDocument()
})

it('places bottom-edge choices above the trigger and absorbs only the first Escape', () => {
  render(
    <dialog open>
      <OptionPicker
        label="Playback speed"
        options={options}
        value="0"
        side="top"
        align="end"
        onChange={() => {}}
      />
    </dialog>,
  )
  const trigger = screen.getByRole('combobox', { name: 'Playback speed' })
  expect(trigger.parentElement).toHaveAttribute('data-side', 'top')
  expect(trigger.parentElement).toHaveAttribute('data-align', 'end')
  fireEvent.pointerOver(trigger, { pointerType: 'mouse' })
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('listbox')).toBeInTheDocument()
  expect(fireEvent.keyDown(dialog, { key: 'Escape', cancelable: true })).toBe(false)
  expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument()
  expect(fireEvent.keyDown(dialog, { key: 'Escape', cancelable: true })).toBe(true)
})

it('keeps deliberate tap access without opening on touch hover', () => {
  render(view())
  const trigger = screen.getByRole('combobox')
  fireEvent.pointerOver(trigger, { pointerType: 'touch' })
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  fireEvent.pointerDown(trigger, { pointerType: 'touch' })
  fireEvent.click(trigger, { detail: 1 })
  expect(screen.getByRole('listbox')).toBeInTheDocument()
})
it('previews keyboard choices, cancels on Escape, and commits with Enter', () => {
  const commit = vi.fn()
  render(view(commit))
  const trigger = screen.getByRole('combobox')
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.keyDown(trigger, { key: 'End' })
  expect(trigger).toHaveAttribute(
    'aria-activedescendant',
    screen.getByRole('option', { name: 'Wheel slip' }).id,
  )
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(commit).not.toHaveBeenCalled()
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  fireEvent.keyDown(trigger, { key: 'b' })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  expect(commit).toHaveBeenCalledExactlyOnceWith('1')
})
it('closes when disabled or clicked away and ignores browser pinch zoom', () => {
  const commit = vi.fn()
  const { rerender } = render(view(commit))
  const trigger = screen.getByRole('combobox')
  fireEvent.wheel(trigger, { deltaY: 10, ctrlKey: true })
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  fireEvent.click(trigger)
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  fireEvent.click(trigger)
  rerender(view(commit, true))
  rerender(view(commit))
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(commit).not.toHaveBeenCalled()
})
