import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RunPicker } from './RunPicker'

afterEach(cleanup)
const options = ['Nominal patrol', 'Blocked route', 'Wheel slip'].map((label, index) => ({
  value: String(index),
  label,
}))
const view = (onChange = vi.fn(), disabled = false) => (
  <RunPicker label="Scenario" options={options} value="0" disabled={disabled} onChange={onChange} />
)

it('opens on wheel without preventing page scroll or committing a run choice', () => {
  const commit = vi.fn()
  render(view(commit))
  const trigger = screen.getByRole('combobox', { name: 'Scenario' })
  expect(fireEvent.wheel(trigger, { deltaY: 40, cancelable: true })).toBe(true)
  const list = screen.getByRole('listbox', { name: 'Scenario' })
  expect(
    within(list).getByRole('option', { name: 'Nominal patrol', selected: true }),
  ).toBeInTheDocument()
  fireEvent.wheel(list, { deltaY: 100 })
  expect(commit).not.toHaveBeenCalled()
  fireEvent.click(within(list).getByRole('option', { name: 'Wheel slip' }))
  expect(commit).toHaveBeenCalledExactlyOnceWith('2')
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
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
