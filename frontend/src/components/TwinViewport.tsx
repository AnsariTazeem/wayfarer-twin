import { useEffect, useRef } from 'react'

import { TwinStage } from '../three/TwinStage'
import type { TelemetryFrame, WorldSnapshot } from '../types/generated'

const UNSUPPORTED_MESSAGE = '3D preview unavailable — WebGL is not enabled in this browser.'

interface TwinViewportProps {
  frame: TelemetryFrame | null
  world: WorldSnapshot | null
  speed: number
}

function showFallback(container: HTMLElement): HTMLParagraphElement {
  const note = document.createElement('p')
  note.className = 'stage-fallback'
  note.setAttribute('role', 'status')
  note.textContent = UNSUPPORTED_MESSAGE
  container.replaceChildren(note)
  return note
}

export function TwinViewport({ frame, world, speed }: TwinViewportProps) {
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
    if (frame) stageRef.current?.applyFrame(frame)
  }, [frame, world])

  return <div className="twin-stage" ref={containerRef} data-testid="twin-stage" />
}
