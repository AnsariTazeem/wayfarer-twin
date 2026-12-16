import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import App from './App'

describe('App', () => {
  it('renders the application shell', () => {
    render(<App />)

    expect(screen.getByRole('heading', { name: 'Wayfarer Twin' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Mission Control' })).toBeInTheDocument()
  })
})
