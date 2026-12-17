import { useEffect, useReducer, useRef, useState } from 'react'

import { TwinStage } from '../three/TwinStage'
import type { ReplayPoses } from '../replay/replaySource'
import type { TelemetryFrame, WorldSnapshot } from '../types/generated'

import { DEFAULT_LAYERS, LAYER_LABELS, toggleLayer, type Layer } from '../three/layers'
import type { CameraPreset } from '../three/cameraPresets'
import './viewport-controls.css'

const CAMERA_LABELS = {
  overview: 'Overview',
  top: 'Top-down',
  chase: 'Chase',
  free: 'Free orbit',
} as const

const UNSUPPORTED_MESSAGE = '3D preview unavailable - WebGL is not enabled in this browser.'

interface TwinViewportProps {
  frame: TelemetryFrame | null
  world: WorldSnapshot | null
  speed: number
  history?: readonly TelemetryFrame[]
  revealCount?: number
  replay?: { poses: ReplayPoses | null; seekVersion: number }
}

function showFallback(container: HTMLElement): HTMLParagraphElement {
  const note = document.createElement('p')
  note.className = 'stage-fallback'
  note.setAttribute('role', 'status')
  note.textContent = UNSUPPORTED_MESSAGE
  container.replaceChildren(note)
  return note
}

export function TwinViewport({
  frame,
  world,
  speed,
  history,
  revealCount,
  replay,
}: TwinViewportProps) {
  const [camera, setCamera] = useState<CameraPreset>('overview')
  const [layers, toggle] = useReducer(toggleLayer, DEFAULT_LAYERS)
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<TwinStage | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    if (!TwinStage.isSupported()) {
      const note = showFallback(container)
      return () => note.remove()
    }

    let stage: TwinStage
    try {
      stage = new TwinStage(container, undefined, setCamera)
    } catch {
      const note = showFallback(container)
      return () => note.remove()
    }

    stageRef.current = stage
    return () => {
      stageRef.current = null
      stage.dispose()
    }
  }, [])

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

  return (
    <div className="twin-frame">
      <div className="twin-stage" ref={containerRef} data-testid="twin-stage" />
      <div className="twin-camera-controls" role="group" aria-label="Camera views">
        {(Object.keys(CAMERA_LABELS) as CameraPreset[]).map((mode) => (
          <button
            type="button"
            key={mode}
            aria-pressed={mode === camera}
            onClick={() =>
              stageRef.current?.setCamera(
                mode,
                window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
              )
            }
          >
            {CAMERA_LABELS[mode]}
          </button>
        ))}
      </div>
      <div className="twin-layer-controls" role="group" aria-label="Scene layers">
        {(Object.keys(LAYER_LABELS) as Layer[]).map((key) => (
          <button key={key} type="button" aria-pressed={layers[key]} onClick={() => toggle(key)}>
            {LAYER_LABELS[key]}
          </button>
        ))}
      </div>
    </div>
  )
}
