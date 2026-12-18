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
  expect(within(modal).getAllByRole('heading', { level: 3 })).toHaveLength(6)
  const card = within(modal).getByTestId('scenario-card-test-scenario-1')
  expect(card).toHaveTextContent('Active scenario')
  expect(card).toHaveTextContent('41 sim s')
  const briefingToggle = within(card).getByText('Mission briefing')
  const briefing = briefingToggle.closest('details')
  expect(briefing).not.toHaveAttribute('open')
  fireEvent.click(briefingToggle)
  expect(briefing).toHaveAttribute('open')
  expect(within(card).getByRole('heading', { name: 'What to observe' })).toBeVisible()
  expect(briefing?.contains(within(card).getByRole('button', { name: 'Launch Scenario 1' }))).toBe(
    false,
  )
  expect(card).toHaveTextContent('Steady waypoint tracking')
  expect(card).toHaveTextContent('Nominal')
  expect(card).toHaveTextContent('baseline')
  fireEvent.click(within(modal).getByText('Launch options'))
  const seed = within(modal).getByLabelText('Seed (optional)')
  const launch = within(card).getByRole('button', { name: 'Launch Scenario 1' })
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
