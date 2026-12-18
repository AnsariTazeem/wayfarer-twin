import { Check, ChevronDown } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import './option-picker.css'

export type OptionChoice = { value: string; label: string }
export const OPTION_PICKER_OPEN_EVENT = 'wayfarer:picker-open'

export function OptionPicker({
  label,
  value,
  options,
  disabled = false,
  onChange,
  className,
  align = 'start',
  side = 'bottom',
  labelIcon,
  hideLabel = false,
}: {
  label: string
  value: string
  options: readonly OptionChoice[]
  disabled?: boolean
  onChange: (value: string) => void
  className?: string
  align?: 'start' | 'end'
  side?: 'top' | 'bottom'
  labelIcon?: ReactNode
  hideLabel?: boolean
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const leaveTimer = useRef<number>()
  const source = useRef<'hover' | 'explicit' | null>(null)
  const pointerType = useRef<string>()
  const search = useRef({ at: 0, text: '' })
  // Browsing is a preview; only choosing an option sends a command.
  const [cursor, setCursor] = useState<number | null>(null)
  const selected = options.findIndex((option) => option.value === value)
  const active = Math.max(0, Math.min(cursor ?? selected, options.length - 1))
  const unavailable = disabled || options.length === 0
  const open = cursor !== null && !unavailable
  if (unavailable && cursor !== null) setCursor(null)

  const dismiss = useCallback(() => {
    window.clearTimeout(leaveTimer.current)
    source.current = null
    search.current = { at: 0, text: '' }
    setCursor(null)
  }, [])

  useEffect(() => () => window.clearTimeout(leaveTimer.current), [])

  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) dismiss()
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // When a picker sits inside a modal, the first Escape closes only its list.
      event.preventDefault()
      dismiss()
    }
    document.addEventListener(OPTION_PICKER_OPEN_EVENT, dismissOutside)
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('focusin', dismissOutside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener(OPTION_PICKER_OPEN_EVENT, dismissOutside)
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('focusin', dismissOutside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [dismiss, open])

  useLayoutEffect(() => {
    const menu = list.current
    const row = menu?.children.item(active)
    if (!open || !menu || !(row instanceof HTMLElement)) return
    const top = row.offsetTop
    const bottom = top + row.offsetHeight
    if (top < menu.scrollTop) menu.scrollTop = top
    else if (bottom > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = bottom - menu.clientHeight
  }, [open, active])

  const preview = (index: number, via: 'hover' | 'explicit') => {
    if (unavailable) return
    window.clearTimeout(leaveTimer.current)
    source.current = via
    if (!open) root.current?.dispatchEvent(new Event(OPTION_PICKER_OPEN_EVENT, { bubbles: true }))
    setCursor(index)
  }
  const step = (change: number) => Math.max(0, Math.min(options.length - 1, active + change))
  const choose = (index: number) => {
    const choice = options[index]
    if (disabled || !choice) return
    dismiss()
    button.current?.focus({ preventScroll: true })
    if (choice.value !== value) onChange(choice.value)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Tab' || event.key === 'Escape') {
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        event.stopPropagation()
      }
      dismiss()
      return
    }
    if (event.ctrlKey || event.metaKey) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open) choose(active)
      else preview(Math.max(0, selected), 'explicit')
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      if (event.key === 'Home') preview(0, 'explicit')
      else if (event.key === 'End') preview(options.length - 1, 'explicit')
      else
        preview(open ? step(event.key === 'ArrowDown' ? 1 : -1) : Math.max(0, selected), 'explicit')
    } else if (event.key.length === 1 && !event.altKey) {
      const now = performance.now()
      search.current = {
        at: now,
        text: (now - search.current.at < 650 ? search.current.text : '') + event.key.toLowerCase(),
      }
      const match = options.findIndex((choice) =>
        choice.label.toLowerCase().startsWith(search.current.text),
      )
      if (match >= 0) preview(match, 'explicit')
    }
  }

  return (
    <div
      className={'run-picker' + (className ? ' ' + className : '')}
      data-align={align}
      data-side={side}
      ref={root}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return
        window.clearTimeout(leaveTimer.current)
        if (!open) preview(Math.max(0, selected), 'hover')
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse' || source.current !== 'hover') return
        window.clearTimeout(leaveTimer.current)
        if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.run-picker')) {
          dismiss()
        } else {
          leaveTimer.current = window.setTimeout(dismiss, 100)
        }
      }}
    >
      {!hideLabel && (
        <label htmlFor={id} className="run-picker-label">
          {labelIcon && <span aria-hidden="true">{labelIcon}</span>}
          {label}
        </label>
      )}
      <button
        type="button"
        role="combobox"
        id={id}
        ref={button}
        value={value}
        disabled={unavailable}
        aria-label={hideLabel ? label : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id + '-list' : undefined}
        aria-activedescendant={open ? id + '-' + active : undefined}
        title={options[selected]?.label}
        onPointerDown={(event) => {
          pointerType.current = event.pointerType
        }}
        onClick={(event) => {
          const kind =
            'pointerType' in event.nativeEvent ? event.nativeEvent.pointerType : pointerType.current
          if (open) dismiss()
          else
            preview(
              Math.max(0, selected),
              event.detail > 0 && kind === 'mouse' ? 'hover' : 'explicit',
            )
        }}
        onKeyDown={onKeyDown}
      >
        <span>{options[selected]?.label ?? value}</span>
        <ChevronDown aria-hidden="true" size={12} />
      </button>
      {open && (
        <div className="run-picker-popup">
          <ul
            id={id + '-list'}
            ref={list}
            role="listbox"
            aria-label={label}
            className="run-picker-menu"
          >
            {options.map((option, index) => (
              <li
                key={option.value}
                id={id + '-' + index}
                role="option"
                aria-selected={option.value === value}
                data-active={active === index ? '' : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
              >
                <span>{option.label}</span>
                {option.value === value && <Check aria-hidden="true" size={13} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
