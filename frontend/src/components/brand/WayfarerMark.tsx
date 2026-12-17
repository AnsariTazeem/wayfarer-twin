interface WayfarerMarkProps {
  size?: number
  className?: string
  label?: string
}

export function WayfarerMark({ size = 24, className, label }: WayfarerMarkProps) {
  const name = label?.trim() || undefined
  const compact = size <= 16

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox={compact ? '0 0 16 16' : '0 0 24 24'}
      fill="none"
      stroke="currentColor"
      strokeWidth={compact ? 2 : 3}
      focusable="false"
      role={name ? 'img' : undefined}
      aria-label={name}
      aria-hidden={name ? undefined : true}
    >
      <path d={compact ? 'M3 2v11h11 M7 2v5l2 2h5' : 'M4.5 3v16.5H21 M10.5 3v5.5l4 4H21'} />
    </svg>
  )
}
