import { expect, it } from 'vitest'

import { scenePalette } from '../three/scenePalette'
import tokens from './tokens.css?raw'

function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    const [r, g, blue] = channels.map((c) =>
      c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
    )
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue
  }
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

it.each([
  ['dark', ':root {'],
  ['light', ":root[data-theme='light'] {"],
])('keeps essential %s pairs legible on flat surfaces', (_, selector) => {
  const start = tokens.indexOf(selector)
  expect(start).toBeGreaterThanOrEqual(0)
  const block = tokens.slice(start, tokens.indexOf('}', start))
  const palette = new Map(
    Array.from(block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g), ([, name, hex]) => [name, hex]),
  )
  const check = (foreground: string, background: string, minimum: number) => {
    const fg = palette.get(foreground)
    const bg = palette.get(background)
    expect(fg).toBeDefined()
    expect(bg).toBeDefined()
    expect(contrast(fg!, bg!), foreground + ' on ' + background).toBeGreaterThanOrEqual(minimum)
  }
  for (const surface of ['surface-base', 'surface-panel', 'surface-raised', 'surface-quiet']) {
    for (const ink of [
      'text-main',
      'text-secondary',
      'text-quiet',
      'accent',
      'signal-good',
      'signal-warn',
      'signal-fault',
    ]) {
      check(ink, surface, 4.5)
    }
    check('focus-ring', surface, 3)
    check('line-emphasis', surface, 3)
  }
  for (const surface of ['control-hover-surface', 'control-selected-surface']) {
    for (const ink of ['text-main', 'text-secondary', 'text-quiet', 'accent']) {
      check(ink, surface, 4.5)
    }
    check('focus-ring', surface, 3)
    check('line-emphasis', surface, 3)
  }
  check('on-accent', 'accent', 4.5)
  for (const role of ['track-observed', 'track-reference', 'track-odometry']) {
    check(role, 'scene-floor', 3)
    check(role, 'surface-panel', 4.5)
  }
})

it('matches the dark canvas fallback to the studio surface before CSS roles resolve', () => {
  const dark = tokens.slice(0, tokens.indexOf('}'))
  const { colors } = scenePalette('dark')
  expect(colors.floor).toBe(colors.background)
  for (const role of ['background', 'floor', 'grid'] as const) {
    expect(dark).toContain(`--scene-${role}: ${colors[role]};`)
  }
})
