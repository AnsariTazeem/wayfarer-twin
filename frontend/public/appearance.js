// This parser-blocking script sets the native scheme before the dashboard can paint.
;(() => {
  let preference
  try {
    preference = window.localStorage.getItem('wayfarer.appearance')
  } catch {
    // Storage can be disabled independently of the system color preference.
  }
  const theme =
    preference === 'light' || preference === 'dark'
      ? preference
      : window.matchMedia?.('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
})()
