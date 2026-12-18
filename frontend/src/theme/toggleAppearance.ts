import { flushSync } from 'react-dom'

import { getAppearance, setAppearancePreference, type ResolvedAppearance } from './appearance'

let active: { target: ResolvedAppearance; transition?: ViewTransition } | undefined

/** Swap schemes in place; no component or renderer is remounted for the reveal. */
export function toggleAppearance(button: HTMLElement) {
  const current = active?.target ?? getAppearance().resolved
  const next = current === 'dark' ? 'light' : 'dark'
  const previous = active
  const entry: NonNullable<typeof active> = { target: next }
  active = entry
  previous?.transition?.skipTransition()
  const root = document.documentElement
  const apply = () => {
    if (active === entry) flushSync(() => setAppearancePreference(next))
  }
  const clear = () => {
    if (active !== entry) return
    active = undefined
    delete root.dataset.themeReveal
    for (const axis of ['x', 'y', 'radius']) root.style.removeProperty('--reveal-' + axis)
  }
  if (
    !document.startViewTransition ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    apply()
    clear()
    return
  }
  const bounds = button.getBoundingClientRect()
  const x = bounds.left + bounds.width / 2
  const y = bounds.top + bounds.height / 2
  const radius = Math.ceil(Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)))
  root.style.setProperty('--reveal-x', x + 'px')
  root.style.setProperty('--reveal-y', y + 'px')
  root.style.setProperty('--reveal-radius', radius + 'px')
  root.dataset.themeReveal = ''
  try {
    const transition = document.startViewTransition(apply)
    entry.transition = transition
    // An interrupted snapshot may skip its animation but must not drop the theme choice.
    void transition.ready.catch(() => {})
    void transition.finished.then(clear, () => {
      apply()
      clear()
    })
  } catch {
    apply()
    clear()
  }
}
