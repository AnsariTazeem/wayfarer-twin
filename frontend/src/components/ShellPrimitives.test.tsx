import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { HintTooltip, MetricValue, Modal, SegmentGroup, ToggleButton } from './ShellPrimitives'

afterEach(() => vi.restoreAllMocks())

it('exposes metric units, named segmented controls and tooltip descriptions', () => {
  const change = vi.fn()
  render(
    <>
      <MetricValue unit="m">0.24</MetricValue>
      <SegmentGroup label="Path layers">
        <ToggleButton active={true} onClick={change}>
          Observed
        </ToggleButton>
        <ToggleButton active={false}>Ideal</ToggleButton>
      </SegmentGroup>
      <HintTooltip text="Connection to the simulation stream.">Online</HintTooltip>
    </>,
  )
  expect(screen.getByText('0.24')).toHaveTextContent('0.24 m')
  expect(screen.getByRole('group', { name: 'Path layers' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Observed', pressed: true }))
  expect(change).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: 'Ideal', pressed: false })).toBeInTheDocument()
  expect(screen.getByText('Online')).toHaveAccessibleDescription(
    'Connection to the simulation stream.',
  )
})

it('opens a labelled native dialog and requests controlled close on cancellation', () => {
  const originalOpen = HTMLDialogElement.prototype.showModal
  const originalClose = HTMLDialogElement.prototype.close
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  try {
    const onClose = vi.fn()
    const { rerender } = render(
      <Modal open={true} title="Run details" onClose={onClose}>
        Run metadata
      </Modal>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Run details' })
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledOnce()
    rerender(
      <Modal open={false} title="Run details" onClose={onClose}>
        Run metadata
      </Modal>,
    )
    expect(dialog).not.toHaveAttribute('open')
  } finally {
    HTMLDialogElement.prototype.showModal = originalOpen
    HTMLDialogElement.prototype.close = originalClose
  }
})
