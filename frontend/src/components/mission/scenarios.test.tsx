import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeScenario } from '../../test/fixtures'
import { ScenarioLibrary } from './ScenarioLibrary'
import { launchRequest, MAX_SEED } from './missionModel'

import { mockDialogMethods } from './dialog.test-utils'

let restoreDialog: () => void
beforeEach(() => {
  restoreDialog = mockDialogMethods()
})
afterEach(() => {
  cleanup()
  restoreDialog()
  vi.restoreAllMocks()
})
const makeCatalog = () =>
  Array.from({ length: 6 }, (_, i) =>
    makeScenario({
      id: `test-scenario-${i}`,
      name: `Scenario ${i}`,
      estimatedDurationS: 40 + i,
    }),
  )

it('uses API catalog metadata, validates seed, and restores focus on accepted launch', async () => {
  const onLaunch = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const scenarios = makeCatalog()
  render(
    <ScenarioLibrary
      scenarios={scenarios}
      catalogState="ready"
      blockedReason={null}
      activeScenarioId="test-scenario-1"
      pending={false}
      nextSpeed={0.5}
      error={null}
      onLaunch={onLaunch}
    />,
  )
  const opener = screen.getByRole('button', { name: 'Scenario library' })
  fireEvent.pointerOver(opener, { pointerType: 'mouse' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.click(opener)
  const modal = screen.getByRole('dialog')
  const index = within(modal).getByRole('region', { name: /Scenarios/ })
  expect(within(index).getAllByRole('button')).toHaveLength(6)
  const card = within(modal).getByTestId('scenario-card-test-scenario-1')
  expect(card).toHaveTextContent('Active scenario')
  expect(card).toHaveTextContent('41 sim s')
  expect(within(card).getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  const briefing = within(modal).getByRole('region', { name: 'Scenario 1' })
  expect(within(briefing).getByRole('heading', { name: 'What to observe' })).toBeVisible()
  expect(briefing).toHaveTextContent('Steady waypoint tracking')
  expect(briefing).toHaveTextContent('baseline')
  expect(card).toHaveTextContent('Nominal')
  const seed = within(modal).getByLabelText('Seed (optional)')
  const launch = within(modal).getByRole('button', { name: 'Launch Scenario 1' })
  expect(briefing).not.toContainElement(launch)
  fireEvent.change(seed, { target: { value: '2147483648' } })
  fireEvent.click(launch)
  expect(within(modal).getByRole('alert')).toHaveTextContent('2,147,483,647')
  expect(onLaunch).not.toHaveBeenCalled()
  fireEvent.change(seed, { target: { value: '42' } })
  fireEvent.click(launch)
  await waitFor(() =>
    expect(onLaunch).toHaveBeenCalledExactlyOnceWith({
      scenarioId: 'test-scenario-1',
      seed: 42,
      speed: 0.5,
    }),
  )
  expect(modal).toHaveAttribute('open')
  expect(seed).toHaveValue('42')
  fireEvent.click(launch)
  await waitFor(() => expect(modal).not.toHaveAttribute('open'))
  expect(opener).toHaveFocus()
})

it('changes only the briefing selection, preserving all catalog rows and the launch footer', () => {
  const onLaunch = vi.fn()
  const scenarios = makeCatalog()
  scenarios[5] = { ...scenarios[5], description: 'Long mission briefing. '.repeat(60) }
  render(
    <ScenarioLibrary
      scenarios={scenarios}
      catalogState="ready"
      blockedReason="Stop the active run before launching another scenario."
      activeScenarioId={null}
      initialScenarioId="test-scenario-2"
      pending={false}
      error={null}
      onLaunch={onLaunch}
    />,
  )
  fireEvent.click(screen.getByTestId('btn-open-library'))
  const index = within(screen.getByRole('region', { name: /Scenarios/ }))
  const rows = index.getAllByRole('button')
  const briefing = screen.getByRole('region', { name: 'Scenario 2' })
  const footerButton = screen.getByRole('button', { name: 'Launch Scenario 2' })
  const seed = screen.getByLabelText('Seed (optional)')
  expect(footerButton).toBeDisabled()
  fireEvent.change(seed, { target: { value: '42' } })
  briefing.scrollTop = 50
  rows[5].focus()
  fireEvent.click(rows[5])
  expect(index.getAllByRole('button')).toEqual(rows)
  expect(rows[5]).toHaveFocus()
  expect(rows[5]).toHaveAttribute('aria-pressed', 'true')
  expect(rows[2]).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('region', { name: 'Scenario 5' })).toBe(briefing)
  expect(briefing).toHaveTextContent('Long mission briefing.')
  expect(briefing.scrollTop).toBe(0)
  expect(screen.getByRole('button', { name: 'Launch Scenario 5' })).toBe(footerButton)
  expect(seed).toHaveValue('42')
  expect(onLaunch).not.toHaveBeenCalled()
})

it('distinguishes unavailable catalog from an empty one', () => {
  const onRetryCatalog = vi.fn()
  render(
    <ScenarioLibrary
      scenarios={[]}
      catalogState="error"
      blockedReason={null}
      activeScenarioId={null}
      pending={false}
      error={null}
      onLaunch={vi.fn()}
      onRetryCatalog={onRetryCatalog}
    />,
  )
  fireEvent.click(screen.getByTestId('btn-open-library'))
  expect(screen.getByRole('alert')).toHaveTextContent('Could not load scenarios.')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(onRetryCatalog).toHaveBeenCalledTimes(1)
})

it('preserves zero seed, rejects decimals and exponential syntax, and omits blank seed', () => {
  expect(launchRequest('a', '  ')).toEqual({ scenarioId: 'a' })
  expect(launchRequest('a', '0')).toEqual({ scenarioId: 'a', seed: 0 })
  expect(launchRequest('a', String(MAX_SEED))).toEqual({ scenarioId: 'a', seed: MAX_SEED })
  for (const invalid of ['1e3', '0.5', '-1', 'abc'])
    expect(() => launchRequest('a', invalid)).toThrow(RangeError)
})
