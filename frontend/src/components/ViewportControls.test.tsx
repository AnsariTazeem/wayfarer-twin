import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'

import type { CameraPreset } from '../three/cameraPresets'
import { ViewportControls } from './ViewportControls'

function Harness() {
  const [camera, setCamera] = useState<CameraPreset>('overview')
  const [zoomed, setZoomed] = useState(false)
  return (
    <ViewportControls
      camera={camera}
      stageId="test-stage"
      zoomed={zoomed}
      onToggleZoom={() => setZoomed(!zoomed)}
      onCameraChange={setCamera}
    />
  )
}

it('offers camera presets and zoom without an overlay picker', () => {
  render(<Harness />)
  const camera = within(screen.getByRole('group', { name: 'Camera view' }))
  const selected = () => camera.getAllByRole('radio', { checked: true })
  expect(selected()).toEqual([camera.getByLabelText('Overview')])
  expect(screen.queryByRole('button', { name: /layers/i })).not.toBeInTheDocument()
  expect(screen.queryAllByRole('checkbox', { hidden: true })).toHaveLength(0)
  fireEvent.click(camera.getByLabelText('Chase'))
  expect(selected()).toEqual([camera.getByLabelText('Chase')])
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  expect(screen.getByRole('button', { name: 'Reset view' })).toBeVisible()
})
