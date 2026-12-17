const DEG_PER_RAD = 180 / Math.PI

export function headingDegrees(thetaRad: number): number {
  // World yaw is counter-clockwise from east. A compass is clockwise from north.
  return (((90 - thetaRad * DEG_PER_RAD) % 360) + 360) % 360
}

export function formatHeading(thetaRad: number | undefined): string {
  if (thetaRad == null || !Number.isFinite(thetaRad)) return '—'
  return `${Math.round(headingDegrees(thetaRad)) % 360}°`
}

export function waypointBearing(
  pose: { x: number; y: number } | null,
  target: { x: number; y: number } | null,
): number | null {
  if (!pose || !target) return null
  const dx = target.x - pose.x
  const dy = target.y - pose.y
  return Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0)
    ? Math.atan2(dy, dx)
    : null
}

export function polarPoint(
  rangeM: number,
  angleDeg: number,
  maxRangeM: number,
  radiusPx: number,
  centerX: number,
  centerY: number,
): { x: number; y: number } {
  const angle = angleDeg / DEG_PER_RAD
  const distance = (Math.min(Math.max(rangeM, 0), maxRangeM) / maxRangeM) * radiusPx
  // Rover-forward is up. Positive sensor bearings turn toward the rover's left.
  return { x: centerX - distance * Math.sin(angle), y: centerY - distance * Math.cos(angle) }
}

export function formatMeasurement(value: number | null | undefined, digits: number, unit: string) {
  if (value == null || !Number.isFinite(value)) return '\u2014'
  const reading = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value
  return reading.toFixed(digits) + ' ' + unit
}
