export const LAYER_LABELS = {
  lidar: 'LiDAR',
  trails: 'Trails',
  ghost: 'Ghost',
  labels: 'Labels',
  route: 'Route',
} as const
export type Layer = keyof typeof LAYER_LABELS
export type LayerState = Record<Layer, boolean>
export const DEFAULT_LAYERS: LayerState = {
  lidar: true,
  trails: true,
  ghost: true,
  labels: true,
  route: true,
}
export function toggleLayer(state: LayerState, layer: Layer): LayerState {
  return { ...state, [layer]: !state[layer] }
}
