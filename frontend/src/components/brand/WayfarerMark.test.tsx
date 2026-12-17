import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { WayfarerMark } from './WayfarerMark'

it('leaves the adjacent wordmark as the only accessible name', () => {
  const { container } = render(
    <h1>
      <WayfarerMark /> Wayfarer Twin
    </h1>,
  )

  expect(screen.getByRole('heading', { name: 'Wayfarer Twin' })).toBeInTheDocument()
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
})

it('names a standalone mark without making it a control', () => {
  render(<WayfarerMark label="Wayfarer Twin" size={16} />)

  const mark = screen.getByRole('img', { name: 'Wayfarer Twin' })
  expect(mark).toHaveAttribute('focusable', 'false')
  expect(mark).toHaveAttribute('width', '16')
  expect(mark).toHaveAttribute('height', '16')
  expect(mark).toHaveAttribute('viewBox', '0 0 16 16')
  expect(mark).toHaveAttribute('stroke', 'currentColor')
})
