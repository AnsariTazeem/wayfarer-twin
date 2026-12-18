import { Moon, Sun } from 'lucide-react'
import { setAppearancePreference, useAppearance } from '../theme/appearance'

export function WorkspaceAppearance() {
  const { preference, resolved } = useAppearance()
  const AppearanceIcon = resolved === 'dark' ? Sun : Moon
  return (
    <span className="workspace-appearance">
      <select
        aria-label="Theme"
        title="Theme"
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
      <span className="appearance-face" aria-hidden="true">
        <AppearanceIcon size={16} />
      </span>
    </span>
  )
}
