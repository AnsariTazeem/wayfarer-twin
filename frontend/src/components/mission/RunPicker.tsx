import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

type Choice = { value: string; label: string }

export function RunPicker({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string
  value: string
  options: readonly Choice[]
  disabled: boolean
  onChange: (value: string) => void
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const lastWheel = useRef(-Infinity)
  const search = useRef({ at: 0, text: '' })
  // Browsing is a preview; only choosing an option sends a command.
  const [cursor, setCursor] = useState<number | null>(null)
  const selected = options.findIndex((option) => option.value === value)
  const active = Math.max(0, Math.min(cursor ?? selected, options.length - 1))
  const open = cursor !== null && !disabled && options.length > 0
  if (disabled && cursor !== null) setCursor(null)

  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setCursor(null)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setCursor(null)
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('focusin', dismissOutside, true)
    document.addEventListener('wheel', dismissOutside, { capture: true, passive: true })
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('focusin', dismissOutside, true)
      document.removeEventListener('wheel', dismissOutside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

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

  const step = (change: number) => Math.max(0, Math.min(options.length - 1, active + change))
  const choose = (index: number) => {
    const choice = options[index]
    if (disabled || !choice) return
    setCursor(null)
    button.current?.focus({ preventScroll: true })
    if (choice.value !== value) onChange(choice.value)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Tab' || event.key === 'Escape') {
      setCursor(null)
      return
    }
    if (event.ctrlKey || event.metaKey) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open) choose(active)
      else setCursor(Math.max(0, selected))
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      if (event.key === 'Home') setCursor(0)
      else if (event.key === 'End') setCursor(options.length - 1)
      else setCursor(open ? step(event.key === 'ArrowDown' ? 1 : -1) : Math.max(0, selected))
    } else if (event.key.length === 1 && !event.altKey) {
      const now = performance.now()
      search.current = {
        at: now,
        text: (now - search.current.at < 650 ? search.current.text : '') + event.key.toLowerCase(),
      }
      const match = options.findIndex((choice) =>
        choice.label.toLowerCase().startsWith(search.current.text),
      )
      if (match >= 0) setCursor(match)
    }
  }

  return (
    <div className="run-picker" ref={root}>
      <label htmlFor={id} className="run-picker-label">
        {label}
      </label>
      <button
        type="button"
        role="combobox"
        id={id}
        ref={button}
        value={value}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id + '-list' : undefined}
        aria-activedescendant={open ? id + '-' + active : undefined}
        title={options[selected]?.label}
        onClick={() => setCursor(open ? null : Math.max(0, selected))}
        onKeyDown={onKeyDown}
        onWheel={(event) => {
          if (
            disabled ||
            event.ctrlKey ||
            Math.abs(event.deltaY) < 1 ||
            Math.abs(event.deltaX) > Math.abs(event.deltaY)
          )
            return
          const now = performance.now()
          if (open && now - lastWheel.current < 130) return
          lastWheel.current = now
          setCursor(open ? step(Math.sign(event.deltaY)) : Math.max(0, selected))
        }}
      >
        <span>{options[selected]?.label ?? value}</span>
        <ChevronDown aria-hidden="true" size={12} />
      </button>
      {open && (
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
      )}
    </div>
  )
}
