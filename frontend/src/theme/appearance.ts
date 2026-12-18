import { useSyncExternalStore } from 'react'

export type ResolvedAppearance = 'dark' | 'light'
export type AppearancePreference = 'system' | ResolvedAppearance
export interface Appearance {
  readonly preference: AppearancePreference
  readonly resolved: ResolvedAppearance
}

const storageKey = 'wayfarer.appearance'
const systemQuery = '(prefers-color-scheme: light)'
const serverAppearance: Appearance = { preference: 'system', resolved: 'dark' }
const parsePreference = (value: string | null): AppearancePreference =>
  value === 'light' || value === 'dark' ? value : 'system'

export function createAppearanceStore(host: Window) {
  const system = host.matchMedia?.(systemQuery)
  let storage: Storage | undefined
  let preference: AppearancePreference = 'system'
  try {
    storage = host.localStorage
    preference = parsePreference(storage.getItem(storageKey))
  } catch {
    // A document with unavailable storage can still change appearance for this visit.
  }
  const resolve = (choice: AppearancePreference) =>
    choice === 'system' ? (system?.matches ? 'light' : 'dark') : choice
  const apply = (theme: ResolvedAppearance) => {
    host.document.documentElement.dataset.theme = theme
    host.document.documentElement.style.colorScheme = theme
    host.document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#0b0c11' : '#f1f1eb')
  }
  let snapshot: Appearance = { preference, resolved: resolve(preference) }
  apply(snapshot.resolved)

  const listeners = new Set<() => void>()
  const update = (choice: AppearancePreference) => {
    const resolved = resolve(choice)
    if (choice === snapshot.preference && resolved === snapshot.resolved) return
    if (resolved !== snapshot.resolved) apply(resolved)
    snapshot = { preference: choice, resolved }
    listeners.forEach((listener) => listener())
  }
  const onSystemChange = () => update(snapshot.preference)
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea !== null && event.storageArea !== storage) return
    if (event.key === storageKey || event.key === null) update(parsePreference(event.newValue))
  }

  system?.addEventListener('change', onSystemChange)
  host.addEventListener('storage', onStorage)
  return {
    get: () => snapshot,
    set: (choice: AppearancePreference) => {
      update(choice)
      try {
        if (choice === 'system') storage?.removeItem(storageKey)
        else storage?.setItem(storageKey, choice)
      } catch {
        // Keep the in-memory choice even when persisting it is denied.
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose: () => {
      system?.removeEventListener('change', onSystemChange)
      host.removeEventListener('storage', onStorage)
      listeners.clear()
    },
  }
}

let store: ReturnType<typeof createAppearanceStore> | undefined
const currentStore = () => (store ??= createAppearanceStore(window))
export const getAppearance = () => currentStore().get()
export const setAppearancePreference = (choice: AppearancePreference) => currentStore().set(choice)
export const subscribeAppearance = (listener: () => void) => currentStore().subscribe(listener)
export const useAppearance = () =>
  useSyncExternalStore(subscribeAppearance, getAppearance, () => serverAppearance)

if (import.meta.hot) import.meta.hot.dispose(() => store?.dispose())
