import { Contrast } from 'lucide-react'
import { setAppearancePreference, useAppearance } from '../theme/appearance'

export function WorkspaceAppearance() {
  const { preference } = useAppearance()
  return (
    <label className="workspace-appearance" title="Choose the dashboard appearance">
      <Contrast aria-hidden="true" size={15} />
      <span>Theme</span>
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
    </label>
  )
}
