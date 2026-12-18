import { useCallback, useEffect, useRef, useState } from 'react'

import { api as localApi, type SimulatorApi } from '../../lib/api'
import type { ArchiveDetailState, ArchiveListState } from './RunArchive'

interface Selection {
  id: string | null
  detail: ArchiveDetailState
}

const NO_SELECTION: Selection = { id: null, detail: { status: 'idle' } }

function messageFor(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export function useRunArchive(api: SimulatorApi = localApi, enabled = true) {
  const [list, setList] = useState<ArchiveListState>({ status: 'loading' })
  const [selection, setSelection] = useState<Selection>(NO_SELECTION)
  const selectedId = useRef<string | null>(null)
  const listVersion = useRef(0)
  const detailVersion = useRef(0)
  const alive = useRef(false)

  const clearSelection = useCallback((runId: string) => {
    if (selectedId.current !== runId) return
    selectedId.current = null
    detailVersion.current += 1
    setSelection(NO_SELECTION)
  }, [])

  const refresh = useCallback(
    async (showLoading = false) => {
      const version = ++listVersion.current
      const current = () => alive.current && listVersion.current === version
      if (showLoading) setList((previous) => ({ status: 'loading', runs: previous.runs }))
      try {
        const runs = await api.listRuns()
        if (!current()) return
        setList({ status: 'ready', runs })
        const id = selectedId.current
        if (id && !runs.some((run) => run.id === id && run.status !== 'running')) clearSelection(id)
      } catch (error) {
        if (current()) {
          setList((previous) => ({
            status: 'error',
            runs: previous.runs,
            message: 'Archive unavailable: ' + messageFor(error, 'Could not load recorded runs.'),
          }))
        }
      }
    },
    [api, clearSelection],
  )

  useEffect(() => {
    if (!enabled) return
    alive.current = true
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void refresh()
    })
    return () => {
      cancelled = true
      alive.current = false
      listVersion.current += 1
      detailVersion.current += 1
    }
  }, [enabled, refresh])

  async function select(runId: string) {
    const version = ++detailVersion.current
    selectedId.current = runId
    setSelection({ id: runId, detail: { status: 'loading', runId } })
    const current = () => alive.current && detailVersion.current === version
    try {
      const run = await api.getRun(runId)
      if (!current()) return
      if (
        run.id !== runId ||
        run.status === 'running' ||
        run.events.some((e) => e.runId !== runId)
      ) {
        throw new Error('The saved details do not match this run.')
      }
      setSelection({ id: runId, detail: { status: 'ready', run } })
    } catch (error) {
      if (current()) {
        setSelection({
          id: runId,
          detail: {
            status: 'error',
            runId,
            message: messageFor(error, 'Could not load this run.'),
          },
        })
      }
    }
  }

  async function remove(runId: string) {
    await api.deleteRun(runId)
    if (!alive.current) return
    clearSelection(runId)
    setList((previous) => ({
      ...previous,
      runs: previous.runs?.filter((run) => run.id !== runId) ?? [],
    }))
    void refresh()
  }

  return {
    list,
    detail: selection.detail,
    selectedRunId: selection.id,
    isSelected: (id: string) => selectedId.current === id,
    select,
    refresh,
    remove,
  }
}
