import type { RunListItem } from '../../types/generated'

export type ArchiveFilter = 'all' | 'completed' | 'aborted'

export function matchesArchiveFilter(run: RunListItem, search: string, filter: ArchiveFilter) {
  return (
    (filter === 'all' || run.status === filter) &&
    (!search ||
      run.scenarioName.toLowerCase().includes(search) ||
      run.id.toLowerCase().includes(search) ||
      String(run.seed).includes(search))
  )
}

export function filterArchivedRuns(
  runs: readonly RunListItem[],
  activeRunId: string | null,
  query: string,
  filter: ArchiveFilter,
): RunListItem[] {
  const search = query.trim().toLowerCase()
  return runs
    .filter((run) => {
      return (
        run.id !== activeRunId &&
        run.status !== 'running' &&
        matchesArchiveFilter(run, search, filter)
      )
    })
    .sort((a, b) => {
      const aTime = Date.parse(a.startedAt)
      const bTime = Date.parse(b.startedAt)
      return (
        (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0) ||
        b.id.localeCompare(a.id)
      )
    })
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function archiveDate(iso: string | null): string {
  if (!iso) return '—'
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? dateTime.format(ms) : '—'
}

export function archiveValue(value: number | null | undefined, precision: number, unit = '') {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${value.toFixed(precision)}${unit}`
}

export function archiveExport(runId: string): { href: string; filename: string } {
  const id = encodeURIComponent(runId)
  return { href: `/api/runs/${id}/export`, filename: `wayfarer-run-${id}.json` }
}

export function deleteFailure(error: unknown): string {
  const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : null
  if (code === 'run_active') return 'Stop the active run before deleting it.'
  if (code === 'run_not_found') return 'This run is no longer available. Refresh the archive.'
  return 'Could not delete this run. Try again.'
}
