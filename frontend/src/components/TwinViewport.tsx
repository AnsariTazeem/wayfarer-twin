import { LocateFixed, Maximize } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

import { TwinStage } from '../three/TwinStage'
import type { ReplayPoses } from '../replay/replaySource'
import type { TelemetryFrame, WorldSnapshot } from '../types/generated'
import type { CameraPreset } from '../three/cameraPresets'
import { LidarPolar } from './sensors/LidarPolar'
import { useArenaInspection } from './useArenaInspection'
import { ViewportControls } from './ViewportControls'
import './viewport-overlay.css'

interface TwinViewportProps {
  overlayActions?: ReactNode | ((fitButton: ReactNode) => ReactNode)
  overlayReadings?: ReactNode
  frame: TelemetryFrame | null
  world: WorldSnapshot | null
  speed: number
  history?: readonly TelemetryFrame[]
  revealCount?: number
  replay?: { poses: ReplayPoses | null; seekVersion: number }
  locatedFrame?: Pick<TelemetryFrame, 'runId' | 'seq'> | null
}

export function TwinViewport({
  frame,
  world,
  speed,
  history,
  revealCount,
  replay,
  locatedFrame,
  overlayActions,
  overlayReadings,
}: TwinViewportProps) {
  const [failure, setFailure] = useState<string | null>(null)
  const [camera, setCamera] = useState<CameraPreset>('overview')
  const stageId = useId()
  const hintId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<TwinStage | null>(null)
  const inspection = useArenaInspection(stageRef)
  const located =
    !!frame &&
    !!locatedFrame &&
    locatedFrame.runId === frame.runId &&
    locatedFrame.seq === frame.seq &&
    Number.isFinite(frame.pose.x) &&
    Number.isFinite(frame.pose.y)

  useEffect(() => {
    const container = containerRef.current
    if (!container || failure !== null) return
    // Only report failures from the current mount; a Strict Mode teardown or
    // unmount can dispose this host before the renderer reports its result.
    const unavailable = (message: string) => {
      let current = true
      queueMicrotask(() => {
        if (current) setFailure(message)
      })
      return () => {
        current = false
      }
    }
    if (!TwinStage.isSupported())
      return unavailable('3D preview unavailable - WebGL is not enabled in this browser.')
    let stage: TwinStage
    try {
      stage = new TwinStage(container, undefined, setCamera)
    } catch {
      container.replaceChildren()
      return unavailable('3D preview unavailable - WebGL could not start in this browser.')
    }
    // This event does not bubble; capture it at the canvas host. Remove the listener
    // before intentionally releasing the context during disposal.
    const onLoss = () => setFailure('3D preview unavailable - the WebGL context was lost.')
    container.addEventListener('webglcontextlost', onLoss, true)
    stageRef.current = stage
    return () => {
      container.removeEventListener('webglcontextlost', onLoss, true)
      stageRef.current = null
      stage.dispose()
    }
  }, [failure])

  useEffect(() => {
    stageRef.current?.setWorld(world)
  }, [world])

  useEffect(() => {
    stageRef.current?.setSpeed(speed)
  }, [speed])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    if (replay) stage.applyReplay(frame, replay.poses, replay.seekVersion)
    else {
      stage.resumeLive()
      if (!frame || revealCount !== undefined) stage.setDisplayState(frame)
      else stage.applyFrame(frame, { appendTrail: !history })
    }
    if (history) {
      stage.prepareReplayTrails(history)
      stage.revealTrails(revealCount ?? history.length)
    }
  }, [frame, world, history, revealCount, replay])

  useEffect(() => {
    stageRef.current?.setLocatedPose(located && frame ? frame.pose : null)
  }, [located, frame, world])

  const fitButton =
    failure === null && inspection.zoomed ? (
      <button
        type="button"
        className="arena-button viewport-fit"
        aria-controls={stageId}
        onClick={() => {
          inspection.setZoom(false)
          containerRef.current?.focus({ preventScroll: true })
        }}
        title="Restore the original framing"
      >
        <Maximize size={16} aria-hidden="true" />
        Fit
      </button>
    ) : null
  const actions =
    typeof overlayActions === 'function' ? (
      overlayActions(fitButton)
    ) : (
      <>
        {fitButton}
        {overlayActions}
      </>
    )

  return (
    <div className="twin-frame">
      <div className="viewport-screen">
        {(overlayActions || fitButton) && <div className="viewport-overlay-actions">{actions}</div>}
        <div
          className="twin-stage"
          id={stageId}
          ref={containerRef}
          data-testid="twin-stage"
          role={failure === null ? 'group' : undefined}
          aria-label={failure === null ? 'Arena view' : undefined}
          aria-describedby={failure === null ? hintId : undefined}
          tabIndex={failure === null ? 0 : undefined}
          {...(failure === null ? inspection.surfaceProps : {})}
        >
          {failure && (
            <p className="stage-fallback" role="status">
              {failure}
            </p>
          )}
        </div>
        {failure === null && (
          <span id={hintId} className="viewport-visually-hidden">
            {inspection.zoomed
              ? 'Drag or use the arrow keys to pan. Double-click, double-tap, or press Escape to fit the view.'
              : 'Double-click, double-tap, or press Enter or Space to zoom in.'}
          </span>
        )}
        {failure === null && (
          <ul className="viewport-path-key" aria-label="Path legend" role="list">
            <li>Observed</li>
            <li className="viewport-path-key__reference">Ideal reference</li>
            <li className="viewport-path-key__odometry">Wheel odometry</li>
          </ul>
        )}
        {failure === null && (
          <div className="viewport-lidar">
            <LidarPolar
              compact
              scan={frame?.sensors.lidar ?? null}
              lidarSpec={world?.lidarSpec ?? null}
            />
          </div>
        )}
        {(overlayReadings || located) && (
          <div className="viewport-overlay-readings">
            {overlayReadings}
            {located && (
              <p className="viewport-located">
                <strong>
                  <LocateFixed size={14} aria-hidden="true" />
                  Located rover pose
                </strong>
                <span>X {frame.pose.x.toFixed(2)} m</span>
                <span>Y {frame.pose.y.toFixed(2)} m</span>
              </p>
            )}
          </div>
        )}
      </div>
      {failure === null && (
        <ViewportControls
          camera={camera}
          onCameraChange={(mode) => {
            if (inspection.zoomed) inspection.setZoom(false)
            stageRef.current?.setCamera(
              mode,
              window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
            )
          }}
        />
      )}
    </div>
  )
}
