import { Moon, Sun } from 'lucide-react'

import { useAppearance } from '../theme/appearance'
import { toggleAppearance } from '../theme/toggleAppearance'

export function WorkspaceAppearance() {
  const { resolved } = useAppearance()
  const AppearanceIcon = resolved === 'dark' ? Sun : Moon
  const destination = resolved === 'dark' ? 'light' : 'dark'
  const label = `Switch to ${destination} theme`
  return (
    <>
      <button
        type="button"
        className="workspace-appearance"
        aria-label={label}
        title={label}
        onClick={({ currentTarget }) => toggleAppearance(currentTarget)}
      >
        <AppearanceIcon aria-hidden="true" size={16} strokeWidth={2} />
      </button>
      <a
        className="workspace-profile"
        href="https://github.com/AnsariTazeem"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="GitHub profile: AnsariTazeem"
        title="GitHub profile: AnsariTazeem"
      >
        <img src={`${import.meta.env.BASE_URL}github-mark.svg`} alt="" width={16} height={16} />
        <span>AnsariTazeem</span>
      </a>
    </>
  )
}
