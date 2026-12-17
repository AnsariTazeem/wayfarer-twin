import { Monitor, Moon, Sun } from 'lucide-react'
import { setAppearancePreference, useAppearance } from '../theme/appearance'

const symbols = { system: Monitor, light: Sun, dark: Moon }

export function WorkspaceAppearance() {
  const { preference } = useAppearance()
  const AppearanceIcon = symbols[preference]
  return (
    <label className="workspace-appearance" title="Choose the dashboard appearance">
      <span>Theme</span>
      <span className="appearance-field">
        <AppearanceIcon aria-hidden="true" size={16} />
        <select
          aria-label="Theme"
          value={preference}
          onChange={({ target }) => {
            if (target.value === 'system' || target.value === 'dark' || target.value === 'light')
              setAppearancePreference(target.value)
          }}
        >
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </span>
    </label>
  )
}
