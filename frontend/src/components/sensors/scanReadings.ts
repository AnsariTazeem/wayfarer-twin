import type { LidarData, LidarSpec } from '../../types/generated'

export type DisplayedScan = { scan: LidarData; spec: LidarSpec }

export function calibratedScan(
  scan: LidarData | null,
  spec: LidarSpec | null,
): DisplayedScan | null {
  if (
    !scan?.valid ||
    !spec ||
    !Number.isFinite(spec.maxRangeM) ||
    spec.maxRangeM <= 0 ||
    !Number.isFinite(spec.angleStartDeg) ||
    !Number.isFinite(spec.angleEndDeg) ||
    spec.angleEndDeg <= spec.angleStartDeg ||
    spec.rays <= 0 ||
    scan.rangesM.length !== spec.rays
  ) {
    return null
  }
  return { scan, spec }
}

export function scanStatus(
  scan: LidarData | null,
  spec: LidarSpec | null,
  displayed: DisplayedScan | null,
) {
  return displayed
    ? 'Scan valid'
    : scan?.valid === false
      ? 'NO SCAN'
      : scan === null
        ? 'Awaiting scan'
        : !spec
          ? 'Calibration unavailable'
          : 'Scan unavailable'
}
