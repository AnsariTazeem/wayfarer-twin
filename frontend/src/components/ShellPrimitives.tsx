import { X } from 'lucide-react'
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

export function MetricValue({ children, unit }: { children: ReactNode; unit?: string }) {
  return (
    <span className="data-value">
      {children}
      {unit ? <span className="metric-unit"> {unit}</span> : null}
    </span>
  )
}

export function HintTooltip({ children, text }: { children: ReactNode; text: string }) {
  const id = useId()
  return (
    <span className="hint-tooltip" tabIndex={0} aria-describedby={id}>
      {children}
      <span id={id} className="hint-tooltip-text" role="tooltip">
        {text}
      </span>
    </span>
  )
}

export function ToggleButton({
  active,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button
      {...props}
      type={props.type ?? 'button'}
      className={'button button-toggle ' + className}
      aria-pressed={active}
    />
  )
}

export function SegmentGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="segmented-control">
      {children}
    </div>
  )
}

export function Modal({
  open,
  title,
  children,
  onClose,
}: {
  open: boolean
  title: string
  children: ReactNode
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      className="modal panel"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header className="panel-heading">
        <h2 id={id}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}>
          <X aria-hidden="true" size={16} />
        </button>
      </header>
      <div className="panel-body">{children}</div>
    </dialog>
  )
}
