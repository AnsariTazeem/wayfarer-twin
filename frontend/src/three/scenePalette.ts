/** Scene-specific surfaces and lighting, plus the same semantic inks as the dashboard. */
const dark = {
  background: '#0e1015',
  floor: '#0e1015',
  grid: '#3d414a',
  gridMajor: '#535964',
  observed: '#45cce2',
  reference: '#baaaff',
  odometry: '#f5b657',
  good: '#7fdcaa',
  warning: '#f7c97e',
  fault: '#ffabba',
  returning: '#ffa66b',
  edge: '#80a7af',
  wall: '#30404a',
  trim: '#64828c',
  dock: '#294b54',
  dockRing: '#69dfdf',
  marker: '#a1bdc5',
  labelBase: '#132331',
  labelInk: '#edf1f4',
  route: '#8598a5',
  scan: '#64d8ef',
  wet: '#38a7ae',
  sky: '#d4e9f9',
  bounce: '#273446',
  key: '#fff0d5',
  rim: '#73b3e8',
  fill: '#ffb071',
}
const light: typeof dark = {
  background: '#edf1ec',
  floor: '#e2e9e6',
  grid: '#bdcac4',
  gridMajor: '#83978d',
  observed: '#006577',
  reference: '#60459c',
  odometry: '#794900',
  good: '#266a44',
  warning: '#775000',
  fault: '#a22d48',
  returning: '#923d12',
  edge: '#556c68',
  wall: '#839b95',
  trim: '#637e76',
  dock: '#738d89',
  dockRing: '#12585d',
  marker: '#526763',
  labelBase: '#f4f8f6',
  labelInk: '#18221e',
  route: '#526773',
  scan: '#00576e',
  wet: '#24767e',
  sky: '#f4f8fd',
  bounce: '#b0b9af',
  key: '#fffaf0',
  rim: '#ccdeea',
  fill: '#fff0da',
}

export type SceneMode = 'light' | 'dark'
export type SceneColors = typeof dark
export interface ScenePalette {
  mode: SceneMode
  colors: SceneColors
}

const tokens = {
  background: '--scene-background',
  floor: '--scene-floor',
  grid: '--scene-grid',
  gridMajor: '--scene-grid-major',
  observed: '--track-observed',
  reference: '--track-reference',
  odometry: '--track-odometry',
  good: '--signal-good',
  warning: '--signal-warn',
  fault: '--signal-fault',
  labelInk: '--text-main',
} as const

export function scenePalette(
  mode: SceneMode,
  style?: Pick<CSSStyleDeclaration, 'getPropertyValue'>,
): ScenePalette {
  const colors = { ...(mode === 'light' ? light : dark) }
  if (style) {
    for (const role of Object.keys(tokens) as (keyof typeof tokens)[]) {
      const value = style.getPropertyValue(tokens[role]).trim()
      if (value) colors[role] = value
    }
  }
  return { mode, colors }
}
