import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { makeRunDetail, makeRunListItem, makeSummary } from '../../test/fixtures'
import { RunArchive, type ArchiveDetailState, type ArchiveListState } from './RunArchive'
import { archiveExport } from './archiveModel'

function actions() {
  return {
    onRefresh: vi.fn(),
    onSelectRun: vi.fn(),
    onOpenReplay: vi.fn(),
    onDeleteRun: vi.fn(),
    onExport: vi.fn(),
  }
}

it('shows finished runs newest-first while excluding the active ID and running records', () => {
  const older = makeRunListItem({ scenarioName: 'Nominal Patrol' })
  const newer = makeRunListItem({
    id: 'wheel-slip-abc124',
    scenarioName: 'Wheel Slip',
    status: 'aborted',
    startedAt: '2026-12-17T11:00:00.000Z',
    seed: 57,
    durationS: 9.2,
    summary: makeSummary({ status: 'aborted', eventCounts: { warning: 2, info: 1, critical: 0 } }),
  })
  const active = makeRunListItem({ id: 'active-run-abc125', scenarioName: 'Do not show active ID' })
  const running = makeRunListItem({
    id: 'still-going-abc126',
    status: 'running',
    scenarioName: 'Still running',
  })
  const callbacks = actions()
  render(
    <RunArchive
      list={{ status: 'ready', runs: [older, active, running, newer] }}
      detail={{ status: 'idle' }}
      activeRunId={active.id}
      selectedRunId={null}
      {...callbacks}
    />,
  )

  const section = screen.getByRole('region', { name: 'Recorded runs' })
  const buttons = within(section).getAllByRole('button', { pressed: false })
  expect(buttons[0]).toHaveTextContent('Wheel Slip')
  expect(buttons[1]).toHaveTextContent('Nominal Patrol')
  expect(buttons).toHaveLength(2)
  expect(buttons[0]).toHaveTextContent('9.2 s · Seed 57')
  expect(buttons[0]).toHaveTextContent('Warnings 2')
  expect(buttons[0].querySelector('time')).toHaveAttribute('datetime', newer.startedAt)

  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Run status' }), { key: 'ArrowDown' })
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Aborted' }))
  expect(within(section).getAllByRole('button', { pressed: false })).toHaveLength(1)
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search runs' }), {
    target: { value: 'missing' },
  })
  expect(screen.getByText('No runs match these filters.')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search runs' }), {
    target: { value: ' 57 ' },
  })
  fireEvent.click(within(section).getByRole('button', { name: /Wheel Slip/ }))
  expect(callbacks.onSelectRun).toHaveBeenCalledExactlyOnceWith(newer.id)
  expect(callbacks.onOpenReplay).not.toHaveBeenCalled()
})

it('keeps selection separate from replay and exports only the exact displayed saved run', () => {
  const run = makeRunDetail()
  const callbacks = actions()
  render(
    <RunArchive
      list={{ status: 'ready', runs: [makeRunListItem()] }}
      detail={{ status: 'ready', run }}
      selectedRunId={run.id}
      {...callbacks}
    />,
  )
  const catalogue = screen.getByRole('region', { name: 'Recorded runs' })
  expect(within(catalogue).getByRole('button', { pressed: true })).toHaveTextContent(run.id)
  expect(screen.getByRole('heading', { name: run.scenarioName })).toBeInTheDocument()
  expect(screen.getByText('Max position error')).toBeInTheDocument()
  expect(screen.getByRole('list', { name: 'Recorded events' })).toHaveTextContent(
    'Mission complete',
  )
  expect(callbacks.onOpenReplay).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Open replay' }))
  expect(callbacks.onOpenReplay).toHaveBeenCalledExactlyOnceWith(run)

  const link = screen.getByRole('link', { name: 'Export JSON' })
  expect(link).toHaveAttribute('href', `/api/runs/${run.id}/export`)
  expect(link).toHaveAttribute('download', `wayfarer-run-${run.id}.json`)
  link.addEventListener('click', (event) => event.preventDefault(), { once: true })
  fireEvent.click(link)
  expect(callbacks.onExport).toHaveBeenCalledExactlyOnceWith(run.id)
  expect(archiveExport('run/a b').href).toBe('/api/runs/run%2Fa%20b/export')
})

it('withholds stale details, including a ready response for a different selection', () => {
  const callbacks = actions()
  const selected = makeRunListItem()
  const list: ArchiveListState = { status: 'ready', runs: [selected] }
  const stale: ArchiveDetailState = {
    status: 'ready',
    run: makeRunDetail({ id: 'previous-run-aabbcc' }),
  }
  const view = render(
    <RunArchive list={list} detail={stale} selectedRunId={selected.id} {...callbacks} />,
  )
  expect(screen.queryByRole('link', { name: 'Export JSON' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Open replay' })).not.toBeInTheDocument()

  view.rerender(
    <RunArchive
      list={list}
      detail={{ status: 'loading', runId: selected.id }}
      selectedRunId={selected.id}
      {...callbacks}
    />,
  )
  expect(screen.getByRole('status')).toHaveTextContent('Loading run details')
  view.rerender(
    <RunArchive
      list={list}
      detail={{ status: 'error', runId: selected.id, message: 'Run no longer available.' }}
      selectedRunId={selected.id}
      {...callbacks}
    />,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Run no longer available.')
  expect(screen.queryByRole('button', { name: 'Delete run' })).not.toBeInTheDocument()
})

it('requires a scoped confirmation and cancels without deleting', async () => {
  const run = makeRunDetail()
  const callbacks = actions()
  render(
    <RunArchive
      list={{ status: 'ready', runs: [makeRunListItem()] }}
      detail={{ status: 'ready', run }}
      selectedRunId={run.id}
      {...callbacks}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Delete run' }))
  const dialog = screen.getByRole('group', { name: 'Confirm run deletion' })
  const keep = within(dialog).getByRole('button', { name: 'Keep run' })
  expect(keep).toHaveFocus()
  fireEvent.click(keep)
  expect(screen.queryByRole('group', { name: 'Confirm run deletion' })).not.toBeInTheDocument()
  expect(callbacks.onDeleteRun).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Delete run' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete recording' }))
  expect(callbacks.onDeleteRun).toHaveBeenCalledExactlyOnceWith(run.id)
  await waitFor(() =>
    expect(screen.queryByRole('group', { name: 'Confirm run deletion' })).not.toBeInTheDocument(),
  )
})

it.each([
  ['run_active', 'Stop the active run before deleting it.'],
  ['run_not_found', 'This run is no longer available. Refresh the archive.'],
])('keeps the confirmation open and explains a %s deletion rejection', async (code, message) => {
  const run = makeRunDetail()
  const callbacks = actions()
  callbacks.onDeleteRun.mockRejectedValueOnce({ code })
  render(
    <RunArchive
      list={{ status: 'ready', runs: [makeRunListItem()] }}
      detail={{ status: 'ready', run }}
      selectedRunId={run.id}
      {...callbacks}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Delete run' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete recording' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.getByRole('group', { name: 'Confirm run deletion' })).toBeInTheDocument()
  expect(callbacks.onDeleteRun).toHaveBeenCalledExactlyOnceWith(run.id)
})

it('shows busy, empty, and retryable archive states without making any requests', () => {
  const callbacks = actions()
  const view = render(
    <RunArchive
      list={{ status: 'loading' }}
      detail={{ status: 'idle' }}
      selectedRunId={null}
      {...callbacks}
    />,
  )
  expect(screen.getByRole('status')).toHaveTextContent('Loading recorded runs')
  expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled()
  view.rerender(
    <RunArchive
      list={{ status: 'ready', runs: [] }}
      detail={{ status: 'idle' }}
      selectedRunId={null}
      {...callbacks}
    />,
  )
  expect(screen.getByText(/No recorded runs yet/)).toBeInTheDocument()
  view.rerender(
    <RunArchive
      list={{ status: 'error', message: 'Archive could not be loaded.' }}
      detail={{ status: 'idle' }}
      selectedRunId={null}
      {...callbacks}
    />,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Archive could not be loaded.')
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(callbacks.onRefresh).toHaveBeenCalledTimes(1)
})

it('does not start replay or another download while the selected deletion is pending', async () => {
  const run = makeRunDetail()
  const callbacks = actions()
  let finishDeletion: () => void = () => {}
  callbacks.onDeleteRun.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishDeletion = resolve
      }),
  )
  render(
    <RunArchive
      list={{ status: 'ready', runs: [makeRunListItem()] }}
      detail={{ status: 'ready', run }}
      selectedRunId={run.id}
      {...callbacks}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Delete run' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete recording' }))
  expect(screen.getByRole('button', { name: 'Open replay' })).toBeDisabled()
  expect(screen.getByText('Export JSON')).toHaveAttribute('aria-disabled', 'true')
  expect(screen.queryByRole('link', { name: 'Export JSON' })).not.toBeInTheDocument()
  finishDeletion()
  await waitFor(() =>
    expect(screen.queryByRole('group', { name: 'Confirm run deletion' })).not.toBeInTheDocument(),
  )
})

it('paginates the entire archive, preserves the selected detail, and resets filters to page one', () => {
  const runs = Array.from({ length: 37 }, (_, i) => {
    const sequence = i + 1
    return makeRunListItem({
      id: 'saved-' + sequence,
      scenarioName: 'Archive sample ' + sequence,
      startedAt: new Date(Date.UTC(2026, 11, 17, 0, i)).toISOString(),
      status: i % 2 ? 'aborted' : 'completed',
    })
  })
  const selected = runs[36]
  render(
    <RunArchive
      list={{ status: 'ready', runs }}
      detail={{ status: 'ready', run: makeRunDetail(selected) }}
      selectedRunId={selected.id}
      {...actions()}
    />,
  )
  const rows = () =>
    within(screen.getByRole('region', { name: 'Recorded runs' })).getAllByRole('button', {
      pressed: false,
    })
  const pager = within(screen.getByRole('navigation', { name: 'Run archive pages' }))
  expect(rows()).toHaveLength(4) // the fifth row is the selected run
  expect(pager.getByText(/of 37 runs/)).toHaveTextContent('1\u20135 of 37 runs')
  expect(pager.getByRole('button', { name: 'Previous page' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )

  fireEvent.click(pager.getByRole('button', { name: 'Go to page 8' }))
  expect(pager.getByRole('button', { name: 'Go to page 8' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(rows().map((row) => row.textContent)).toEqual([
    expect.stringContaining('Archive sample 2'),
    expect.stringContaining('Archive sample 1'),
  ])
  expect(screen.getByRole('heading', { name: selected.scenarioName })).toBeInTheDocument()
  expect(pager.getByRole('button', { name: 'Next page' })).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(pager.getByRole('button', { name: 'Previous page' }))
  expect(pager.getByText('Page 7 of 8')).toBeInTheDocument()

  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Run status' }), { key: 'ArrowDown' })
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Aborted' }))
  expect(pager.getByText('Page 1 of 4')).toBeInTheDocument()
  expect(rows()).toHaveLength(5)
  fireEvent.click(pager.getByRole('button', { name: 'Next page' }))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search runs' }), {
    target: { value: 'saved-2' },
  })
  expect(pager.getByText(/of 6 runs/)).toHaveTextContent('1\u20135 of 6 runs')
  expect(pager.getByText('Page 1 of 2')).toBeInTheDocument()
})

it('clamps the page when deleting or refreshing removes the last page', () => {
  const runs = Array.from({ length: 6 }, (_, i) =>
    makeRunListItem({
      id: 'recording-' + i,
      startedAt: new Date(Date.UTC(2026, 11, 17, 0, i)).toISOString(),
    }),
  )
  const controls = actions()
  const view = render(
    <RunArchive
      list={{ status: 'ready', runs }}
      detail={{ status: 'idle' }}
      selectedRunId={null}
      {...controls}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  expect(screen.getByText('Page 2 of 2')).toBeInTheDocument()
  view.rerender(
    <RunArchive
      list={{ status: 'ready', runs: runs.slice(1) }}
      detail={{ status: 'idle' }}
      selectedRunId={null}
      {...controls}
    />,
  )
  expect(screen.getByText(/of 5 runs/)).toHaveTextContent('1\u20135 of 5 runs')
  expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument()
  view.rerender(
    <RunArchive
      list={{ status: 'ready', runs }}
      detail={{ status: 'idle' }}
      selectedRunId={null}
      {...controls}
    />,
  )
  expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()
})
