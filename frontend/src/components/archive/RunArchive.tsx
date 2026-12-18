import { Archive, ChevronLeft, ChevronRight, Download, Play, RefreshCw, Trash2 } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'

import type { RunDetail, RunListItem } from '../../types/generated'
import { OptionPicker } from '../OptionPicker'
import { RunDetailPanel } from './RunDetailPanel'
import {
  archiveDate,
  archiveExport,
  archiveValue,
  deleteFailure,
  filterArchivedRuns,
  matchesArchiveFilter,
  type ArchiveFilter,
} from './archiveModel'

import './archive.css'

export type ArchiveListState =
  | { status: 'loading'; runs?: readonly RunListItem[] }
  | { status: 'ready'; runs: readonly RunListItem[] }
  | { status: 'error'; message: string; runs?: readonly RunListItem[] }

export type ArchiveDetailState =
  | { status: 'idle' }
  | { status: 'loading'; runId: string }
  | { status: 'ready'; run: RunDetail }
  | { status: 'error'; runId: string; message: string }

export type ArchiveReplayRequest =
  { status: 'loading'; runId: string } | { status: 'error'; runId: string; message: string }

interface RunArchiveProps {
  list: ArchiveListState
  detail: ArchiveDetailState
  selectedRunId: string | null
  activeRunId?: string | null
  replayRequest?: ArchiveReplayRequest | null
  onRefresh(): void
  onSelectRun(runId: string): void
  onOpenReplay(run: RunDetail): void
  onExport?(runId: string): void
  onDownload?(runId: string, filename: string): Promise<void>
  onDeleteRun(runId: string): Promise<void> | void
}

const PAGE_SIZE = 5
const ARCHIVE_FILTERS = [
  { value: 'all', label: 'All statuses' },
  { value: 'completed', label: 'Completed' },
  { value: 'aborted', label: 'Aborted' },
] as const

function pageLinks(page: number, pages: number): number[] {
  return [...new Set([1, page - 1, page, page + 1, pages])]
    .filter((n) => n >= 1 && n <= pages)
    .sort((a, b) => a - b)
}

type Removal =
  { id: string; status: 'confirm' | 'deleting' } | { id: string; status: 'error'; message: string }

export function RunArchive({
  list,
  detail,
  selectedRunId,
  activeRunId = null,
  replayRequest = null,
  onRefresh,
  onSelectRun,
  onOpenReplay,
  onExport,
  onDownload,
  onDeleteRun,
}: RunArchiveProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ArchiveFilter>('all')
  const [requestedPage, setPage] = useState(1)
  const [removal, setRemoval] = useState<Removal | null>(null)
  const [exportRequest, setExportRequest] = useState<
    | { runId: string; status: 'loading' }
    | { runId: string; status: 'error'; message: string }
    | null
  >(null)
  const keepButton = useRef<HTMLButtonElement>(null)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const runs = list.runs
  const archived = useMemo(
    () => filterArchivedRuns(runs ?? [], activeRunId, '', 'all'),
    [runs, activeRunId],
  )
  const search = query.trim().toLowerCase()
  const matching = useMemo(
    () => archived.filter((run) => matchesArchiveFilter(run, search, filter)),
    [archived, search, filter],
  )
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE))
  const page = Math.min(requestedPage, pages)
  // A refresh or deletion can remove the last page. Stay on the new last page.
  if (page !== requestedPage) setPage(page)
  const start = (page - 1) * PAGE_SIZE
  const rows = matching.slice(start, start + PAGE_SIZE)
  const selected = archived.find((run) => run.id === selectedRunId)
  const shown =
    selected &&
    detail.status === 'ready' &&
    detail.run.id === selected.id &&
    detail.run.status !== 'running'
      ? detail.run
      : null
  const pending = selected && detail.status === 'loading' && detail.runId === selected.id
  const detailError =
    selected && detail.status === 'error' && detail.runId === selected.id ? detail.message : null
  const openRemoval = shown && removal?.id === shown.id ? removal : null
  const needsFocus = openRemoval?.status === 'confirm'
  const deletingShownRun = openRemoval?.status === 'deleting'
  const shownReplayRequest = shown?.id === replayRequest?.runId ? replayRequest : null
  const openingShownRun = shownReplayRequest?.status === 'loading'

  useEffect(() => {
    if (needsFocus) keepButton.current?.focus()
  }, [needsFocus])

  async function download(runId: string) {
    if (!onDownload || exportRequest?.status === 'loading') return
    setExportRequest({ runId, status: 'loading' })
    try {
      await onDownload(runId, archiveExport(runId).filename)
      setExportRequest(null)
    } catch {
      setExportRequest({
        runId,
        status: 'error',
        message: 'Could not download this recording. Try again.',
      })
    }
  }

  function cancelRemoval() {
    setRemoval(null)
    deleteButton.current?.focus()
  }

  async function confirmRemoval(run: RunDetail) {
    if (openRemoval?.id !== run.id || openRemoval.status === 'deleting') return
    setRemoval({ id: run.id, status: 'deleting' })
    try {
      await onDeleteRun(run.id)
      setRemoval((current) => (current?.id === run.id ? null : current))
    } catch (error) {
      setRemoval((current) =>
        current?.id === run.id
          ? { id: run.id, status: 'error', message: deleteFailure(error) }
          : current,
      )
    }
  }

  return (
    <section className="run-archive" aria-label="Run archive">
      <header className="run-archive__header">
        <div>
          <h2>Run archive</h2>
          <p>
            {archived.length} {archived.length === 1 ? 'recorded run' : 'recorded runs'}
          </p>
        </div>
        <button type="button" onClick={onRefresh} disabled={list.status === 'loading'}>
          <RefreshCw size={16} aria-hidden="true" />
          Refresh
        </button>
      </header>

      <div className="run-archive__layout">
        <section
          className="run-archive__catalogue"
          aria-label="Recorded runs"
          aria-busy={list.status === 'loading'}
        >
          {archived.length > 0 && (
            <div className="run-archive__filters">
              <label>
                Search runs
                <input
                  type="search"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setPage(1)
                  }}
                  placeholder="Scenario, run ID or seed"
                />
              </label>
              <OptionPicker
                label="Run status"
                value={filter}
                options={ARCHIVE_FILTERS}
                className="run-archive__status-picker"
                align="end"
                onChange={(value) => {
                  const choice = ARCHIVE_FILTERS.find((option) => option.value === value)
                  if (!choice) return
                  setFilter(choice.value)
                  setPage(1)
                }}
              />
            </div>
          )}
          {list.status === 'loading' && <p role="status">Loading recorded runs…</p>}
          {list.status === 'error' && <p role="alert">{list.message}</p>}
          {list.status === 'ready' && archived.length === 0 && (
            <div className="run-archive__empty">
              <Archive size={20} aria-hidden="true" />
              <p>No recorded runs yet. Launch a scenario to save a run here.</p>
            </div>
          )}
          {archived.length > 0 && rows.length === 0 && <p>No runs match these filters.</p>}
          {matching.length > 0 && (
            <nav className="run-archive__pagination" aria-label="Run archive pages">
              <p aria-live="polite" aria-atomic="true">
                <span>
                  <strong>
                    {start + 1}
                    {'\u2013'}
                    {start + rows.length}
                  </strong>{' '}
                  of {matching.length} {matching.length === 1 ? 'run' : 'runs'}
                </span>
                {pages > 1 && (
                  <span className="run-archive__page-index">
                    Page {page} of {pages}
                  </span>
                )}
              </p>
              {pages > 1 && (
                <div className="run-archive__page-controls">
                  <button
                    type="button"
                    aria-label="Previous page"
                    aria-disabled={page === 1}
                    onClick={() => setPage(Math.max(1, page - 1))}
                  >
                    <ChevronLeft size={15} aria-hidden="true" />
                  </button>
                  <div className="run-archive__page-links">
                    {pageLinks(page, pages).map((target, index, links) => (
                      <Fragment key={target}>
                        {index > 0 && target - links[index - 1] > 1 && (
                          <span aria-hidden="true">{'\u2026'}</span>
                        )}
                        <button
                          type="button"
                          aria-label={'Go to page ' + target}
                          aria-current={page === target ? 'page' : undefined}
                          onClick={() => setPage(target)}
                        >
                          {target}
                        </button>
                      </Fragment>
                    ))}
                  </div>
                  <button
                    type="button"
                    aria-label="Next page"
                    aria-disabled={page === pages}
                    onClick={() => setPage(Math.min(pages, page + 1))}
                  >
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              )}
            </nav>
          )}
          {rows.length > 0 && (
            <ul className="run-archive__list">
              {rows.map((run) => (
                <li key={run.id}>
                  <button
                    type="button"
                    className="run-archive__row"
                    aria-pressed={run.id === selectedRunId}
                    onClick={() => {
                      if (removal?.status !== 'deleting') setRemoval(null)
                      onSelectRun(run.id)
                    }}
                  >
                    <span className="run-archive__row-title">
                      <strong>{run.scenarioName}</strong>
                      <span className="run-archive__mono">{run.id}</span>
                    </span>
                    <span className="run-archive__badge" data-status={run.status}>
                      {run.status}
                    </span>
                    <time dateTime={run.startedAt}>{archiveDate(run.startedAt)}</time>
                    <span className="run-archive__mono">
                      {archiveValue(run.durationS, 1, ' s')} · Seed {run.seed}
                    </span>
                    <span className="run-archive__row-stats">
                      <span>Max error {archiveValue(run.summary?.maxPositionErrorM, 2, ' m')}</span>
                      <span>Waypoints {archiveValue(run.summary?.waypointsReached, 0)}</span>
                      <span>Warnings {archiveValue(run.summary?.eventCounts.warning, 0)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="run-archive__detail" aria-label="Selected run">
          {!selected && <p>Select a recorded run to see its details.</p>}
          {pending && <p role="status">Loading run details…</p>}
          {detailError && <p role="alert">{detailError}</p>}
          {selected && !shown && !pending && !detailError && <p>Run details are not loaded.</p>}
          {shown && (
            <>
              <RunDetailPanel detail={shown} />
              <div className="run-archive__actions">
                <button
                  type="button"
                  className="run-archive__primary"
                  disabled={deletingShownRun || openingShownRun}
                  onClick={() => onOpenReplay(shown)}
                >
                  <Play size={16} aria-hidden="true" />
                  {openingShownRun ? 'Opening replay.' : 'Open replay'}
                </button>
                {onDownload ? (
                  <button
                    type="button"
                    disabled={deletingShownRun || exportRequest?.status === 'loading'}
                    onClick={() => void download(shown.id)}
                  >
                    <Download size={16} aria-hidden="true" />
                    {exportRequest?.status === 'loading' ? 'Exporting.' : 'Export JSON'}
                  </button>
                ) : (
                  <a
                    href={deletingShownRun ? undefined : archiveExport(shown.id).href}
                    download={archiveExport(shown.id).filename}
                    aria-disabled={deletingShownRun || undefined}
                    onClick={() => {
                      if (!deletingShownRun) onExport?.(shown.id)
                    }}
                  >
                    <Download size={16} aria-hidden="true" />
                    Export JSON
                  </a>
                )}
                <button
                  type="button"
                  ref={deleteButton}
                  className="run-archive__danger"
                  onClick={() => setRemoval({ id: shown.id, status: 'confirm' })}
                  disabled={openingShownRun || removal?.status === 'deleting'}
                >
                  <Trash2 size={16} aria-hidden="true" />
                  Delete run
                </button>
              </div>
              {exportRequest?.status === 'error' && exportRequest.runId === shown.id && (
                <p role="alert">{exportRequest.message}</p>
              )}
              {shownReplayRequest?.status === 'error' && (
                <p role="alert">{shownReplayRequest.message}</p>
              )}
              {openRemoval && (
                <div
                  className="run-archive__confirm"
                  role="group"
                  aria-label="Confirm run deletion"
                  aria-busy={openRemoval.status === 'deleting'}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && openRemoval.status !== 'deleting') {
                      event.stopPropagation()
                      cancelRemoval()
                    }
                  }}
                >
                  <p>Delete this run? Its recorded frames will be permanently removed.</p>
                  {openRemoval.status === 'error' && <p role="alert">{openRemoval.message}</p>}
                  <div className="run-archive__actions">
                    <button
                      type="button"
                      ref={keepButton}
                      onClick={cancelRemoval}
                      disabled={openRemoval.status === 'deleting'}
                    >
                      Keep run
                    </button>
                    <button
                      type="button"
                      className="run-archive__danger"
                      onClick={() => void confirmRemoval(shown)}
                      disabled={openRemoval.status === 'deleting'}
                    >
                      {openRemoval.status === 'deleting' ? 'Deleting…' : 'Delete recording'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </section>
  )
}
