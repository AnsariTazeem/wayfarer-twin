import type { Event, StartRunRequest } from '../../types/generated'

export const LIVE_SPEEDS = [0.5, 1, 2, 4] as const
export const MAX_SEED = 2_147_483_647

export type MissionMode = 'live' | 'replay'
export type CatalogState = 'loading' | 'ready' | 'error'

export function launchRequest(
  scenarioId: string,
  seedText: string,
  speed?: number,
): StartRunRequest {
  const rawSeed = seedText.trim()
  if (!rawSeed) return speed === undefined ? { scenarioId } : { scenarioId, speed }
  const seed = Number(rawSeed)
  if (!/^\d+$/.test(rawSeed) || !Number.isSafeInteger(seed) || seed < 0 || seed > MAX_SEED) {
    throw new RangeError('Enter a whole-number seed from 0 to 2,147,483,647.')
  }
  return speed === undefined ? { scenarioId, seed } : { scenarioId, seed, speed }
}

export const degrees = (radians: number) => (radians * 180) / Math.PI

/** North is +Y and clockwise from north, matching the compass display. */
export function headingDegrees(thetaRad: number): number {
  return Math.round((((90 - degrees(thetaRad)) % 360) + 360) % 360) % 360
}

export function formatMetric(number: number | null | undefined, precision: number): string {
  return number === null || number === undefined || !Number.isFinite(number)
    ? '\u2014'
    : (Math.abs(number) < 0.5 * 10 ** -precision ? 0 : number).toFixed(precision)
}

export function chronologicalEvents(events: readonly Event[]): Event[] {
  return [...events].sort((a, b) => a.t - b.t || a.eventSeq - b.eventSeq)
}
