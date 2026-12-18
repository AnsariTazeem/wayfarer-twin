import { Box, Focus, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import { useId } from 'react'

import type { CameraPreset } from '../three/cameraPresets'
import './arena-button.css'
import './viewport-controls.css'

const CAMERAS = [
  ['overview', 'Overview', 'Look across the whole arena', Box],
  ['top', 'Top-down', 'Look down on the arena', Scan],
  ['chase', 'Chase', 'Follow the displayed rover', Focus],
] as const

interface ViewportControlsProps {
  camera: CameraPreset
  zoomed: boolean
  stageId: string
  onToggleZoom(): void
  onCameraChange(camera: CameraPreset): void
}

export function ViewportControls({
  camera,
  zoomed,
  stageId,
  onToggleZoom,
  onCameraChange,
}: ViewportControlsProps) {
  const cameraGroup = useId()

  return (
    <div className="viewport-controls">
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
                <span className="viewport-camera-face arena-button">
                  <Icon size={16} aria-hidden="true" />
                  <span className="viewport-camera-label">{label}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <button
          className="viewport-zoom arena-button"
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
      </div>
    </div>
  )
}
