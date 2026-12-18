import { ArrowUpRight, BookOpen, Library, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { ScenarioInfo, StartRunRequest } from '../../types/generated'
import { launchRequest, type CatalogState } from './missionModel'
import type { MissionController } from './useMissionControls'
import './mission.css'

interface ScenarioLibraryProps {
  scenarios: readonly ScenarioInfo[]
  catalogState: CatalogState
  activeScenarioId: string | null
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
  blockedReason,
  pending,
  nextSpeed,
  error,
  onLaunch,
  onRetryCatalog,
}: ScenarioLibraryProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const dialogId = useId(),
    title = useId(),
    seedId = useId(),
    seedErrorId = useId()
  const [seed, setSeed] = useState('')
  const [seedError, setSeedError] = useState<string | null>(null)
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
        aria-labelledby={title}
        onClose={() => opener.current?.focus()}
      >
        <header className="mission-dialog-head">
          <div>
            <h2 id={title}>Scenario library</h2>
            <p>Compare missions, inspect their briefings, and choose a run.</p>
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
        {catalogState === 'loading' ? <p role="status">Loading scenarios…</p> : null}
        {catalogState === 'error' ? (
          <div role="alert">
            <p>Could not load scenarios.</p>
            {onRetryCatalog ? (
              <button className="button button-secondary" type="button" onClick={onRetryCatalog}>
                Retry
              </button>
            ) : null}
          </div>
        ) : null}
        {catalogState === 'ready' && scenarios.length === 0 ? (
          <p>No scenarios are available.</p>
        ) : null}
        {blockedReason ? <p className="mission-note">{blockedReason}</p> : null}
        {error ? (
          <p className="mission-error" role="alert">
            {error}
          </p>
        ) : null}
        <details className="mission-advanced">
          <summary>Launch options</summary>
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
        </details>
        {seedError ? (
          <p className="mission-error" id={seedErrorId} role="alert">
            {seedError}
          </p>
        ) : null}
        <ul className="mission-catalog">
          {scenarios.map((scenario) => (
            <li
              key={scenario.id}
              className="mission-scenario"
              data-testid={`scenario-card-${scenario.id}`}
            >
              <header>
                <span className="mission-tag" data-difficulty={scenario.difficulty}>
                  {scenario.difficulty}
                </span>
                {activeScenarioId === scenario.id ? (
                  <span className="mission-tag">Active scenario</span>
                ) : null}
                <h3>{scenario.name}</h3>
                <p>{scenario.subtitle}</p>
              </header>
              <p className="scenario-duration">
                <strong>Estimated:</strong> {scenario.estimatedDurationS} sim s
              </p>
              <details className="scenario-briefing">
                <summary>
                  <BookOpen size={14} aria-hidden="true" /> Mission briefing
                </summary>
                <ul className="mission-tags" aria-label="Tags">
                  {scenario.tags.map((tag) => (
                    <li className="mission-tag" key={tag}>
                      {tag}
                    </li>
                  ))}
                </ul>
                <p>{scenario.description}</p>
                {scenario.observe.length ? (
                  <div>
                    <h4>What to observe</h4>
                    <ul>
                      {scenario.observe.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </details>
              <button
                type="button"
                className="button button-primary"
                data-testid={`btn-launch-${scenario.id}`}
                disabled={Boolean(blockedReason) || pending || catalogState !== 'ready'}
                onClick={() => void launch(scenario.id)}
              >
                Launch {scenario.name}
              </button>
            </li>
          ))}
        </ul>
      </dialog>
    </>
  )
}
