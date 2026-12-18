import React from 'react'
import ReactDOM from 'react-dom/client'

import App from './App'
import '@fontsource-variable/jetbrains-mono'
import { getAppearance } from './theme/appearance'
import './styles.css'
import './styles/studio.css'
import './styles/studio-typography.css'
import './styles/studio-mobile.css'

getAppearance()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
