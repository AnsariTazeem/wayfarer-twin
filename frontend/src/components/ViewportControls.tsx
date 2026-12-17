import { useId } from 'react'

import type { CameraPreset } from '../three/cameraPresets'
import { LAYER_LABELS, type Layer, type LayerState } from '../three/layers'
import './viewport-controls.css'

const CAMERAS = [
  ['overview', 'Overview', 'Look across the whole arena'],
  ['top', 'Top-down', 'Look down on the arena'],
  ['chase', 'Chase', 'Follow the displayed rover'],
  ['free', 'Free orbit', 'Rotate, pan and zoom freely'],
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
  onCameraChange(camera: CameraPreset): void
  onLayerToggle(layer: Layer): void
}

export function ViewportControls({
  camera,
  layers,
  onCameraChange,
  onLayerToggle,
}: ViewportControlsProps) {
  const cameraGroup = useId()
  return (
    <div className="viewport-controls">
      <fieldset className="viewport-control-group">
        <legend>Camera view</legend>
        <div className="viewport-options">
          {CAMERAS.map(([key, label, hint]) => (
            <label className="viewport-choice" key={key} title={hint}>
              <input
                type="radio"
                name={cameraGroup}
                value={key}
                checked={key === camera}
                onChange={() => onCameraChange(key)}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="viewport-control-group">
        <legend>Scene layers</legend>
        <div className="viewport-options">
          {(Object.keys(LAYER_LABELS) as Layer[]).map((key) => (
            <label className="viewport-choice" key={key} title={LAYER_HINTS[key]}>
              <input type="checkbox" checked={layers[key]} onChange={() => onLayerToggle(key)} />
              {LAYER_LABELS[key]}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  )
}
