import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppearancePreference } from '../theme/appearance'
import { WorkspaceAppearance } from './WorkspaceAppearance'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  act(() => setAppearancePreference('system'))
})

it('switches directly both ways, remembers the choice, and keeps keyboard focus', () => {
  setAppearancePreference('dark')
  render(<WorkspaceAppearance />)
  const button = screen.getByRole('button', { name: 'Switch to light theme' })
  button.focus()
  fireEvent.click(button)
  expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  expect(localStorage.getItem('wayfarer.appearance')).toBe('light')
  expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBe(button)
  expect(button).toHaveFocus()
  fireEvent.click(button)
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  expect(screen.getByRole('link', { name: 'GitHub profile: AnsariTazeem' })).toHaveAttribute(
    'href',
    'https://github.com/AnsariTazeem',
  )
})

it('uses the button center as the reveal origin and switches immediately with reduced motion', async () => {
  setAppearancePreference('dark')
  const start = vi.fn((update: () => void) => {
    update()
    return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition: vi.fn() }
  })
  Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start })
  try {
    render(<WorkspaceAppearance />)
    const button = screen.getByRole('button', { name: 'Switch to light theme' })
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 20, 34, 34))
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    fireEvent.click(button)
    expect(document.documentElement.style.getPropertyValue('--reveal-x')).toBe('117px')
    expect(document.documentElement.style.getPropertyValue('--reveal-y')).toBe('37px')
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    await act(async () => {})
    expect(document.documentElement).not.toHaveAttribute('data-theme-reveal')
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    fireEvent.click(button)
    expect(start).toHaveBeenCalledTimes(1)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  } finally {
    Reflect.deleteProperty(document, 'startViewTransition')
  }
})
