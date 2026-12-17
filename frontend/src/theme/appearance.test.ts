import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAppearanceStore } from './appearance'

const key = 'wayfarer.appearance'
const bootstrap = readFileSync(resolve('public/appearance.js'), 'utf8')
const stores: ReturnType<typeof createAppearanceStore>[] = []
function start() {
  const store = createAppearanceStore(window)
  stores.push(store)
  return store
}

function systemPreference(initial: 'light' | 'dark') {
  const events = new EventTarget()
  const media = Object.assign(events, { matches: initial === 'light' })
  vi.stubGlobal('matchMedia', () => media)
  return (theme: 'light' | 'dark') => {
    media.matches = theme === 'light'
    events.dispatchEvent(new Event('change'))
  }
}

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  delete document.documentElement.dataset.theme
  document.documentElement.style.removeProperty('color-scheme')
})

describe('appearance', () => {
  it.each([
    [null, 'light', 'light'],
    [null, 'dark', 'dark'],
    ['dark', 'light', 'dark'],
    ['light', 'dark', 'light'],
    ['other', 'light', 'light'],
    ['system', 'dark', 'dark'],
  ] as const)('matches the first paint for %s on %s', (saved, system, expected) => {
    systemPreference(system)
    if (saved !== null) localStorage.setItem(key, saved)
    runInNewContext(bootstrap, { document, window })
    expect(document.documentElement.dataset.theme).toBe(expected)
    expect(document.documentElement.style.colorScheme).toBe(expected)
    const store = start()
    expect(store.get().resolved).toBe(expected)
    expect(document.documentElement.dataset.theme).toBe(expected)
  })

  it('follows system changes only in System and applies the new scheme before notifying', () => {
    const setSystem = systemPreference('light')
    const store = start()
    const seen: string[] = []
    const unsubscribe = store.subscribe(() => {
      seen.push(
        `${store.get().preference}/${store.get().resolved}/${document.documentElement.dataset.theme}`,
      )
    })
    setSystem('dark')
    store.set('light')
    expect(localStorage.getItem(key)).toBe('light')
    const fixed = store.get()
    setSystem('light')
    setSystem('dark')
    expect(store.get()).toBe(fixed)
    store.set('system')
    expect(localStorage.getItem(key)).toBeNull()
    expect(seen).toEqual(['system/dark/dark', 'light/light/light', 'system/dark/dark'])
    unsubscribe()
    setSystem('light')
    expect(seen).toHaveLength(3)
    expect(store.get().resolved).toBe('light')
  })

  it('keeps the user choice in memory when reading or writing storage is blocked', () => {
    systemPreference('light')
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError')
    })
    runInNewContext(bootstrap, { document, window })
    const store = start()
    expect(store.get()).toEqual({ preference: 'system', resolved: 'light' })
    store.set('dark')
    expect(store.get()).toEqual({ preference: 'dark', resolved: 'dark' })
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it('uses a defined fallback without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined)
    runInNewContext(bootstrap, { document, window })
    expect(document.documentElement.dataset.theme).toBe('dark')
    const store = start()
    expect(store.get()).toEqual({ preference: 'system', resolved: 'dark' })
    store.set('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('syncs choices and clears from other tabs, ignoring unrelated settings', () => {
    systemPreference('dark')
    const store = start()
    const send = (eventKey: string | null, value: string | null, storageArea = localStorage) =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: eventKey, newValue: value, storageArea }),
      )
    send('another-setting', 'light')
    send(key, 'light', sessionStorage)
    expect(store.get().resolved).toBe('dark')
    send(key, 'light')
    expect(store.get()).toEqual({ preference: 'light', resolved: 'light' })
    send(null, null)
    expect(store.get()).toEqual({ preference: 'system', resolved: 'dark' })
  })
})
