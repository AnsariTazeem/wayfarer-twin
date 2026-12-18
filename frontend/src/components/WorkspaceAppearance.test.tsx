import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { setAppearancePreference } from '../theme/appearance'
import { WorkspaceAppearance } from './WorkspaceAppearance'

afterEach(() => setAppearancePreference('system'))

it('shows an icon-only Theme picker with all three appearance choices', () => {
  setAppearancePreference('system')
  const { container } = render(<WorkspaceAppearance />)
  const theme = screen.getByRole('combobox', { name: 'Theme' })
  expect(theme).toHaveValue('system')
  expect(container.querySelector('.appearance-face')).toHaveAttribute('aria-hidden', 'true')
  expect(
    within(theme)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual(['System', 'Light', 'Dark'])
  fireEvent.change(theme, { target: { value: 'light' } })
  expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  fireEvent.change(theme, { target: { value: 'dark' } })
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  expect(theme).toHaveValue('dark')
  fireEvent.change(theme, { target: { value: 'system' } })
  expect(theme).toHaveValue('system')
})
