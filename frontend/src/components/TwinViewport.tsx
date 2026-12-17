import { useEffect, useReducer, useRef } from 'react'

import { TwinStage } from '../three/TwinStage'
import type { TelemetryFrame, WorldSnapshot } from '../types/generated'

import { DEFAULT_LAYERS, LAYER_LABELS, toggleLayer, type Layer } from '../three/layers'
import './viewport-controls.css'

const UNSUPPORTED_MESSAGE = '3D preview unavailable - WebGL is not enabled in this browser.'

interface TwinViewportProps {
  frame: TelemetryFrame | null
  world: WorldSnapshot | null
  speed: number
  history?: readonly TelemetryFrame[]
  revealCount?: number
}

function showFallback(container: HTMLElement): HTMLParagraphElement {
  const note = document.createElement('p')
  note.className = 'stage-fallback'
  note.setAttribute('role', 'status')
  note.textContent = UNSUPPORTED_MESSAGE
  container.replaceChildren(note)
  return note
}

export function TwinViewport({ frame, world, speed, history, revealCount }: TwinViewportProps) {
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
      stage = new TwinStage(container)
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
    if (frame) stage.applyFrame(frame, { appendTrail: !history, snap: revealCount !== undefined })
    if (history) {
      stage.prepareReplayTrails(history)
      stage.revealTrails(revealCount ?? history.length)
    }
  }, [frame, world, history, revealCount])
  useEffect(() => {
    stageRef.current?.setLayers(layers)
  }, [layers])

  return (
    <div className="twin-frame">
      <div className="twin-stage" ref={containerRef} data-testid="twin-stage" />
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
