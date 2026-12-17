import { LocateFixed } from 'lucide-react'
import { useEffect, useReducer, useRef, useState } from 'react'

import { TwinStage } from '../three/TwinStage'
import type { ReplayPoses } from '../replay/replaySource'
import type { TelemetryFrame, WorldSnapshot } from '../types/generated'
import { DEFAULT_LAYERS, toggleLayer } from '../three/layers'
import type { CameraPreset } from '../three/cameraPresets'
import { ViewportControls } from './ViewportControls'

interface TwinViewportProps {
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
}: TwinViewportProps) {
  const [failure, setFailure] = useState<string | null>(null)
  const [camera, setCamera] = useState<CameraPreset>('overview')
  const [layers, toggle] = useReducer(toggleLayer, DEFAULT_LAYERS)
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<TwinStage | null>(null)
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
    stageRef.current?.setLayers(layers)
  }, [layers])
  useEffect(() => {
    stageRef.current?.setLocatedPose(located && frame ? frame.pose : null)
  }, [located, frame, world])

  return (
    <div className="twin-frame">
      <div className="viewport-screen">
        <div className="twin-stage" ref={containerRef} data-testid="twin-stage">
          {failure && (
            <p className="stage-fallback" role="status">
              {failure}
            </p>
          )}
        </div>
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
      {failure === null && (
        <ViewportControls
          camera={camera}
          layers={layers}
          onCameraChange={(mode) =>
            stageRef.current?.setCamera(
              mode,
              window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
            )
          }
          onLayerToggle={toggle}
        />
      )}
    </div>
  )
}
