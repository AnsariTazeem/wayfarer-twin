import { Box, ChevronDown, Focus, Layers, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import { useId, useRef, useState } from 'react'

import type { CameraPreset } from '../three/cameraPresets'
import { LAYER_LABELS, type Layer, type LayerState } from '../three/layers'
import './viewport-controls.css'

const CAMERAS = [
  ['overview', 'Overview', 'Look across the whole arena', Box],
  ['top', 'Top-down', 'Look down on the arena', Scan],
  ['chase', 'Chase', 'Follow the displayed rover', Focus],
] as const

const LAYER_HINTS: Record<Layer, string> = {
  lidar: 'LiDAR scan from the displayed frame',
  trails: 'Paths traveled by the rover and its references',
  ghost: 'Reference rover pose',
  labels: 'Arena labels',
  route: 'Planned route',
}

interface ViewportControlsProps {
  camera: CameraPreset
  layers: LayerState
  zoomed: boolean
  stageId: string
  onToggleZoom(): void
  onCameraChange(camera: CameraPreset): void
  onLayerToggle(layer: Layer): void
}

export function ViewportControls({
  camera,
  layers,
  zoomed,
  stageId,
  onToggleZoom,
  onCameraChange,
  onLayerToggle,
}: ViewportControlsProps) {
  const cameraGroup = useId()
  const layerTray = useId()
  const [layersOpen, setLayersOpen] = useState(false)
  const layersButton = useRef<HTMLButtonElement>(null)
  const enabled = Object.values(layers).filter(Boolean).length

  return (
    <div
      className="viewport-controls"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && layersOpen) {
          setLayersOpen(false)
          layersButton.current?.focus()
        }
      }}
    >
      <div className="viewport-toolstrip">
        <fieldset className="viewport-control-group">
          <legend className="viewport-visually-hidden">Camera view</legend>
          <div className="viewport-cameras">
            {CAMERAS.map(([key, label, hint, Icon]) => (
              <label className="viewport-camera" key={key} title={label + ': ' + hint}>
                <input
                  type="radio"
                  name={cameraGroup}
                  value={key}
                  checked={key === camera}
                  onChange={() => onCameraChange(key)}
                />
                <span className="viewport-camera-face">
                  <Icon size={16} aria-hidden="true" />
                  <span className="viewport-camera-label">{label}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <button
          className="viewport-zoom"
          type="button"
          aria-controls={stageId}
          onClick={onToggleZoom}
          title={zoomed ? 'Restore the original framing' : 'Zoom in to pan the arena'}
        >
          {zoomed ? (
            <ZoomOut size={16} aria-hidden="true" />
          ) : (
            <ZoomIn size={16} aria-hidden="true" />
          )}
          {zoomed ? 'Reset view' : 'Zoom in'}
        </button>
        <button
          className="viewport-layers-trigger"
          type="button"
          aria-controls={layerTray}
          aria-expanded={layersOpen}
          aria-label={'Scene layers, ' + enabled + ' enabled'}
          onClick={() => setLayersOpen((current) => !current)}
          ref={layersButton}
        >
          <Layers size={16} aria-hidden="true" />
          <span>Layers</span>
          <span className="viewport-layer-count" aria-hidden="true">
            {enabled}
          </span>
          <ChevronDown className="viewport-layers-chevron" size={13} aria-hidden="true" />
        </button>
      </div>
      <fieldset
        className="viewport-control-group viewport-layer-tray"
        id={layerTray}
        hidden={!layersOpen}
      >
        <legend className="viewport-visually-hidden">Scene layers</legend>
        <div className="viewport-layers">
          {(Object.keys(LAYER_LABELS) as Layer[]).map((key) => (
            <label className="viewport-layer" key={key} title={LAYER_HINTS[key]}>
              <input type="checkbox" checked={layers[key]} onChange={() => onLayerToggle(key)} />
              {LAYER_LABELS[key]}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  )
}
