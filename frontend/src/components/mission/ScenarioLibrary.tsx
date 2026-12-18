import { ArrowUpRight, BookOpen, ChevronRight, Library, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ScenarioInfo, StartRunRequest } from '../../types/generated'
import { launchRequest, type CatalogState } from './missionModel'
import type { MissionController } from './useMissionControls'
import './mission.css'
import './scenario-library.css'

interface ScenarioLibraryProps {
  scenarios: readonly ScenarioInfo[]
  catalogState: CatalogState
  activeScenarioId: string | null
  initialScenarioId?: string | null
  blockedReason: string | null
  pending: boolean
  nextSpeed?: number
  error: string | null
  onLaunch(input: StartRunRequest): Promise<boolean>
  onRetryCatalog?(): void
}

export function ScenarioLibraryFooter({ control }: { control: MissionController }) {
  return (
    <footer className="studio-library-footer">
      <ScenarioLibrary
        scenarios={control.scenarios}
        catalogState={control.catalogState}
        activeScenarioId={control.activeRun?.scenarioId ?? null}
        initialScenarioId={control.selected}
        blockedReason={control.blockLaunch}
        pending={control.busy}
        nextSpeed={control.nextSpeed}
        onLaunch={control.launch}
        onRetryCatalog={control.onRetryCatalog}
        error={control.errorText}
      />
    </footer>
  )
}

export function ScenarioLibrary({
  scenarios,
  catalogState,
  activeScenarioId,
  initialScenarioId,
  blockedReason,
  pending,
  nextSpeed,
  error,
  onLaunch,
  onRetryCatalog,
}: ScenarioLibraryProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const briefing = useRef<HTMLElement>(null)
  const dialogId = useId(),
    title = useId(),
    indexTitle = useId(),
    briefingId = useId(),
    briefingTitle = useId(),
    seedId = useId(),
    seedErrorId = useId()
  const [seed, setSeed] = useState('')
  const [seedError, setSeedError] = useState<string | null>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const selected =
    scenarios.find(({ id }) => id === previewId) ??
    scenarios.find(({ id }) => id === (activeScenarioId ?? initialScenarioId)) ??
    scenarios[0]
  const canLaunch = Boolean(selected) && !blockedReason && !pending && catalogState === 'ready'

  useLayoutEffect(() => {
    if (briefing.current) briefing.current.scrollTop = 0
  }, [selected?.id])

  const launch = async (id: string) => {
    if (blockedReason || pending) return
    let request: StartRunRequest
    try {
      request = launchRequest(id, seed, nextSpeed)
    } catch (err) {
      setSeedError(err instanceof Error ? err.message : 'Invalid run seed.')
      return
    }
    if ((await onLaunch(request)) && dialog.current?.open) dialog.current.close()
  }

  return (
    <>
      <button
        className="mission-library-link"
        data-testid="btn-open-library"
        aria-haspopup="dialog"
        aria-controls={dialogId}
        type="button"
        ref={opener}
        onClick={() => dialog.current?.showModal()}
      >
        <Library size={16} aria-hidden="true" />
        <span className="mission-library-label">Scenario library</span>
        <ArrowUpRight className="mission-library-arrow" size={14} aria-hidden="true" />
      </button>
      <dialog
        id={dialogId}
        ref={dialog}
        className="mission-dialog mission-catalog-dialog"
        data-has-scenarios={selected ? '' : undefined}
        aria-labelledby={title}
        onClose={() => opener.current?.focus()}
      >
        <header className="mission-dialog-head">
          <div>
            <h2 id={title}>Scenario library</h2>
            <p>Choose a scenario to review its briefing before launch.</p>
          </div>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => dialog.current?.close()}
          >
            <X size={16} aria-hidden="true" />
            Close
          </button>
        </header>
        <div className="scenario-library-body">
          {catalogState === 'loading' ? <p role="status">Loading scenarios.</p> : null}
          {catalogState === 'error' ? (
            <div role="alert" className="scenario-library-notice">
              <p>Could not load scenarios.</p>
              {onRetryCatalog ? (
                <button className="button button-secondary" type="button" onClick={onRetryCatalog}>
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
          {catalogState === 'ready' && !selected ? <p>No scenarios are available.</p> : null}
          {selected && (
            <div className="scenario-library-panes">
              <section className="scenario-library-index" aria-labelledby={indexTitle}>
                <h3 id={indexTitle}>
                  Scenarios <span>{scenarios.length}</span>
                </h3>
                <ul className="scenario-library-list">
                  {scenarios.map((scenario) => (
                    <li key={scenario.id} data-testid={`scenario-card-${scenario.id}`}>
                      <button
                        type="button"
                        className="scenario-library-choice"
                        aria-pressed={selected.id === scenario.id}
                        aria-controls={briefingId}
                        onClick={() => setPreviewId(scenario.id)}
                      >
                        <strong>{scenario.name}</strong>
                        <ChevronRight size={15} aria-hidden="true" />
                        <span className="scenario-library-choice-meta">
                          <span className="mission-tag" data-difficulty={scenario.difficulty}>
                            {scenario.difficulty}
                          </span>
                          <span>{scenario.estimatedDurationS} sim s</span>
                          {activeScenarioId === scenario.id ? <span>Active scenario</span> : null}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
              <section
                className="scenario-library-briefing"
                id={briefingId}
                ref={briefing}
                aria-labelledby={briefingTitle}
                tabIndex={0}
              >
                <div className="scenario-library-briefing-intro">
                  <p className="scenario-library-kicker">
                    <BookOpen size={14} aria-hidden="true" /> Mission briefing
                  </p>
                  <h3 id={briefingTitle} aria-live="polite">
                    {selected.name}
                  </h3>
                  <p className="scenario-library-subtitle">{selected.subtitle}</p>
                </div>
                {selected.tags.length > 0 && (
                  <ul className="mission-tags" aria-label="Tags">
                    {selected.tags.map((tag) => (
                      <li className="mission-tag" key={tag}>
                        {tag}
                      </li>
                    ))}
                  </ul>
                )}
                <p>{selected.description}</p>
                {selected.observe.length > 0 && (
                  <div className="scenario-library-observe">
                    <h4>What to observe</h4>
                    <ul>
                      {selected.observe.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
        <footer className="scenario-library-launch">
          {(blockedReason || error || seedError) && (
            <div className="scenario-library-launch-messages">
              {blockedReason && <p className="mission-note">{blockedReason}</p>}
              {error && (
                <p className="mission-error" role="alert">
                  {error}
                </p>
              )}
              {seedError && (
                <p className="mission-error" id={seedErrorId} role="alert">
                  {seedError}
                </p>
              )}
            </div>
          )}
          {selected && (
            <div className="scenario-library-launch-actions">
              <div className="mission-advanced scenario-library-seed">
                <label htmlFor={seedId}>Seed (optional)</label>
                <input
                  id={seedId}
                  type="text"
                  inputMode="numeric"
                  value={seed}
                  placeholder="Choose automatically"
                  aria-invalid={Boolean(seedError)}
                  aria-describedby={seedError ? seedErrorId : undefined}
                  onChange={(event) => {
                    setSeed(event.target.value)
                    setSeedError(null)
                  }}
                />
              </div>
              <button
                type="button"
                className="button button-primary"
                aria-label={'Launch ' + selected.name}
                data-testid={`btn-launch-${selected.id}`}
                disabled={!canLaunch}
                onClick={() => void launch(selected.id)}
              >
                Launch scenario
              </button>
            </div>
          )}
        </footer>
      </dialog>
    </>
  )
}
