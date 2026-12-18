import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { makeReplaySource } from '../../replay/replaySource'
import { createReplayStore, type ReplayStore } from '../../replay/replayStore'
import {
  makeFrame,
  makeFramesResponse,
  makeRunDetail,
  makeRunMeta,
  makeScenario,
} from '../../test/fixtures'
import { MissionActions, MissionControls, MissionSetup } from './MissionControls'
import { ScenarioLibraryFooter } from './ScenarioLibrary'
import { useMissionControls, type MissionControlsProps } from './useMissionControls'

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

type Props = MissionControlsProps
function Harness(props: Props) {
  const control = useMissionControls(props)
  return (
    <>
      <MissionActions control={control} />
      <MissionSetup control={control} />
      <MissionControls control={control} />
      <ScenarioLibraryFooter control={control} />
    </>
  )
}
const build = (overrides: Partial<Props> = {}): Props => ({
  scenarios: [makeScenario()],
  catalogState: 'ready',
  activeRun: null,
  frame: null,
  speed: 1,
  connection: 'online',
  stale: false,
  pending: false,
  mode: 'live',
  error: null,
  onModeChange: vi.fn(),
  onLaunch: vi.fn(async () => undefined),
  onStop: vi.fn(async () => undefined),
  onRestart: vi.fn(async () => undefined),
  onSpeed: vi.fn(async () => undefined),
  ...overrides,
})

it('keeps idle speed local, carries it to start, and prevents repeated launches', async () => {
  let finish: () => void = () => undefined
  const onLaunch = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const props = build({ onLaunch })
  render(<Harness {...props} />)
  fireEvent.click(screen.getByLabelText('Next run speed'))
  fireEvent.click(screen.getByRole('option', { name: '4\u00d7' }))
  expect(props.onSpeed).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }))
  fireEvent.click(screen.getByRole('button', { name: 'Starting…' }))
  expect(onLaunch).toHaveBeenCalledExactlyOnceWith({ scenarioId: 'nominal-patrol', speed: 4 })
  finish()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start run' })).toBeEnabled())
})

it('does not claim idle or enable a new run until a simulator snapshot arrives', () => {
  const props = build({ hasLiveSnapshot: false })
  const { rerender } = render(<Harness {...props} />)
  expect(screen.getByRole('status', { name: 'Simulator status' })).toHaveTextContent(
    'Awaiting simulator',
  )
  expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled()
  rerender(<Harness {...props} hasLiveSnapshot />)
  expect(screen.getByRole('status', { name: 'Simulator status' })).toHaveTextContent('Ready')
  expect(screen.getByRole('button', { name: 'Start run' })).toBeEnabled()
})

it('uses only acknowledged live speed and blocks live commands in replay', async () => {
  const activeRun = makeRunMeta()
  const props = build({ activeRun, frame: makeFrame(10) })
  const { rerender } = render(<Harness {...props} />)
  expect(screen.getByTestId('live-clock')).toHaveTextContent('0.50 s')
  fireEvent.click(screen.getByLabelText('Live speed'))
  fireEvent.click(screen.getByRole('option', { name: '2\u00d7' }))
  expect(props.onSpeed).toHaveBeenCalledExactlyOnceWith(2)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled())
  expect(screen.getByLabelText('Live speed')).toHaveValue('1')
  rerender(<Harness {...props} speed={2} />)
  expect(screen.getByLabelText('Live speed')).toHaveValue('2')
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(props.onStop).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled())
  expect(screen.queryByRole('button', { name: 'Live' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Back to arena' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Replay' }))
  expect(props.onRestart).toHaveBeenCalledExactlyOnceWith(activeRun.id)
  expect(props.onModeChange).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Replay' })).toBeEnabled())
  rerender(<Harness {...props} mode="replay" />)
  expect(screen.queryByRole('button', { name: 'Replay' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Back to arena' }))
  expect(props.onModeChange).toHaveBeenCalledExactlyOnceWith('live')
  expect(screen.queryByTestId('live-clock')).not.toBeInTheDocument()
  expect(screen.queryByRole('group', { name: 'Run setup' })).not.toBeInTheDocument()
  expect(screen.getByRole('status', { name: 'Simulator status' })).toHaveTextContent('Replay')
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByTestId('btn-open-library'))
  expect(
    within(screen.getByRole('dialog')).getByRole('button', { name: /launch/iu }),
  ).toBeDisabled()
})

it('highlights acknowledged completion and abort without mislabeling a running rover', () => {
  const props = build({ runStatus: 'completed' })
  const { rerender } = render(<Harness {...props} />)
  const badge = () => screen.getByRole('status', { name: 'Simulator status' })
  expect(badge()).toHaveTextContent('Completed')
  expect(badge()).toHaveAttribute('data-tone', 'good')
  rerender(<Harness {...props} activeRun={makeRunMeta()} />)
  expect(badge()).toHaveTextContent('Running')
  expect(badge()).toHaveAttribute('data-tone', 'active')
  rerender(<Harness {...props} runStatus="aborted" />)
  expect(badge()).toHaveTextContent('Aborted')
  expect(badge()).toHaveAttribute('data-tone', 'warn')
  rerender(<Harness {...props} mode="replay" hasSavedRun />)
  expect(badge()).toHaveTextContent('Replay')
  expect(badge()).toHaveAttribute('data-tone', 'replay')
})

it('does not create a live clock from a different run and disables controls if the link drops', () => {
  render(
    <Harness
      {...build({
        activeRun: makeRunMeta(),
        frame: makeFrame(8, { runId: 'archived' }),
        connection: 'offline',
        stale: true,
      })}
    />,
  )
  expect(screen.getByTestId('status-pill')).toHaveTextContent('Last known: running')
  expect(screen.getByTestId('live-clock')).toHaveTextContent('—')
  expect(screen.getByLabelText('Live speed')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled()
})

function ReplayActionsHarness({ store }: { store: ReplayStore }) {
  const control = useMissionControls(build({ mode: 'replay' }))
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return <MissionActions control={control} replayControls={{ store, state }} />
}

it('pauses and resumes the saved run from the arena controls without losing time', () => {
  const store = createReplayStore()
  store.load(makeReplaySource(makeRunDetail(), makeFramesResponse()))
  store.seek(0.25)
  render(<ReplayActionsHarness store={store} />)
  const controls = within(screen.getByRole('group', { name: 'Arena run controls' }))
  fireEvent.click(controls.getByRole('button', { name: 'Pause' }))
  act(() => store.advance(100))
  expect(store.getSnapshot()).toMatchObject({ playing: false, playheadS: 0.25 })

  fireEvent.click(controls.getByRole('button', { name: 'Play' }))
  act(() => store.advance(100))
  expect(store.getSnapshot()).toMatchObject({ playing: true, playheadS: 0.35 })
  expect(controls.getByRole('button', { name: 'Back to arena' })).toBeEnabled()
  expect(controls.queryByRole('button', { name: 'Start run' })).not.toBeInTheDocument()

  act(() => store.clear())
  expect(controls.getByRole('button', { name: 'Play' })).toBeDisabled()
})

it('keeps scenario and speed in a compact setup group and launches the chosen scenario', async () => {
  const props = build({
    scenarios: [makeScenario(), makeScenario({ id: 'wheel-slip', name: 'Wet Floor - Wheel Slip' })],
  })
  render(<Harness {...props} />)
  const setup = within(screen.getByRole('group', { name: 'Run setup' }))
  const scenario = setup.getByRole('combobox', { name: 'Scenario' })
  const speed = setup.getByRole('combobox', { name: 'Next run speed' })
  fireEvent.click(scenario)
  fireEvent.click(screen.getByRole('option', { name: 'Wet Floor - Wheel Slip' }))
  fireEvent.click(speed)
  fireEvent.click(screen.getByRole('option', { name: '2\u00d7' }))
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }))
  await waitFor(() =>
    expect(props.onLaunch).toHaveBeenCalledExactlyOnceWith({ scenarioId: 'wheel-slip', speed: 2 }),
  )
})
