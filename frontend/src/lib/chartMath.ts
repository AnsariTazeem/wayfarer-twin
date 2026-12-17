export const CHART_POINT_LIMIT = 800

export interface TimedPoint {
  t: number
}

/** Retain both extrema, in sample order, in each interior bucket. */
export function downsampleIndices(
  values: readonly (number | null | undefined)[],
  maxPoints = CHART_POINT_LIMIT,
): number[] {
  const max = Math.min(CHART_POINT_LIMIT, Number.isFinite(maxPoints) ? Math.floor(maxPoints) : 0)
  if (max <= 0 || values.length === 0) return []
  if (values.length <= max) return values.map((_, index) => index)
  if (max === 1) return [0]

  const included = [0]
  const interior = values.length - 2
  const bucketCount = Math.floor((max - 2) / 2)
  for (let bucket = 0; bucket < bucketCount; bucket++) {
    const start = 1 + Math.floor((bucket * interior) / bucketCount)
    const end = 1 + Math.floor(((bucket + 1) * interior) / bucketCount)
    let low = Infinity
    let high = -Infinity
    let minAt = -1
    let maxAt = -1
    for (let i = start; i < end; i++) {
      const value = values[i]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      if (value < low) {
        low = value
        minAt = i
      }
      if (value > high) {
        high = value
        maxAt = i
      }
    }
    if (minAt < 0) continue
    included.push(Math.min(minAt, maxAt))
    if (minAt !== maxAt) included.push(Math.max(minAt, maxAt))
  }
  included.push(values.length - 1)
  return included
}

/** Generate a small 1/2/5 decimal tick scale guaranteed to contain the finite bounds. */
export function niceTicks(min: number, max: number, target = 5): number[] {
  const low = Number.isFinite(min) && Number.isFinite(max) ? Math.min(min, max) : 0
  const high = Number.isFinite(min) && Number.isFinite(max) ? Math.max(min, max) : 1
  const pad = low === high ? Math.max(0.05, Math.abs(high) * 0.1) : 0
  const raw = (high - low + 2 * pad) / Math.max(2, Math.min(10, Math.round(target) || 5))
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const normalized = raw / magnitude
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude
  if (step <= 0 || !Number.isFinite(step)) return [0, 1]
  const first = Math.floor((low - pad) / step + 1e-9)
  const last = Math.ceil((high + pad) / step - 1e-9)
  return Array.from({ length: Math.min(24, last - first + 1) }, (_, i) =>
    Number(((first + i) * step).toPrecision(12)),
  )
}

/** Find a source frame in an already time-sorted run. Choose the earlier frame on a tie. */
export function nearestIndexByTime(frames: readonly TimedPoint[], seconds: number): number {
  if (!frames.length || !Number.isFinite(seconds)) return -1
  let lo = 0
  let hi = frames.length
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (frames[mid].t < seconds) lo = mid + 1
    else hi = mid
  }
  if (lo === 0) return 0
  if (lo === frames.length) return lo - 1
  return seconds - frames[lo - 1].t <= frames[lo].t - seconds ? lo - 1 : lo
}
