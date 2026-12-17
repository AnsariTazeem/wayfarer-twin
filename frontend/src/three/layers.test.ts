import { expect, it } from 'vitest'
import { DEFAULT_LAYERS, LAYER_LABELS, toggleLayer, type Layer } from './layers'

it('toggles each named layer without changing other layers or the defaults', () => {
  for (const layer of Object.keys(LAYER_LABELS) as Layer[]) {
    const changed = toggleLayer(DEFAULT_LAYERS, layer)
    expect(changed[layer]).toBe(false)
    for (const k of Object.keys(DEFAULT_LAYERS) as Layer[])
      if (k !== layer) expect(changed[k]).toBe(true)
    expect(toggleLayer(changed, layer)).toEqual(DEFAULT_LAYERS)
  }
})
