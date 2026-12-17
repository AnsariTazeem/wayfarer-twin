import { fireEvent, render, screen, within } from '@testing-library/react'
import { useReducer, useState } from 'react'
import { expect, it } from 'vitest'

import type { CameraPreset } from '../three/cameraPresets'
import { DEFAULT_LAYERS, toggleLayer } from '../three/layers'
import { ViewportControls } from './ViewportControls'

function Harness() {
  const [camera, setCamera] = useState<CameraPreset>('overview')
  const [layers, toggle] = useReducer(toggleLayer, DEFAULT_LAYERS)
  return (
    <ViewportControls
      camera={camera}
      layers={layers}
      onCameraChange={setCamera}
      onLayerToggle={toggle}
    />
  )
}

it('selects one camera while each layer keeps its own state', () => {
  render(<Harness />)
  const camera = within(screen.getByRole('group', { name: 'Camera view' }))
  const layers = within(screen.getByRole('group', { name: 'Scene layers' }))
  const selectedCamera = () => camera.getAllByRole('radio', { checked: true })
  const selectedLayers = () => layers.getAllByRole('checkbox', { checked: true })
  expect(selectedCamera()).toEqual([camera.getByLabelText('Overview')])
  const originalLayers = selectedLayers()
  fireEvent.click(camera.getByLabelText('Chase'))
  expect(selectedCamera()).toEqual([camera.getByLabelText('Chase')])
  expect(selectedLayers()).toEqual(originalLayers)
  fireEvent.click(layers.getByLabelText('LiDAR'))
  expect(layers.getByLabelText('LiDAR')).not.toBeChecked()
  expect(selectedLayers()).toHaveLength(originalLayers.length - 1)
  expect(selectedCamera()).toEqual([camera.getByLabelText('Chase')])
})
