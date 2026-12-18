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
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#0b0c11' : '#f1f1eb')
})()
