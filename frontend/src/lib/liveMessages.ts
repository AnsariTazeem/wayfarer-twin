import type { WsMessage } from '../types/ws'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function numberFields(value: unknown, fields: readonly string[]): boolean {
  return record(value) && fields.every((key) => finite(value[key]))
}

function run(value: unknown): boolean {
  return (
    record(value) &&
    value.schemaVersion === '1.0' &&
    typeof value.id === 'string' &&
    typeof value.scenarioName === 'string' &&
    finite(value.speed) &&
    record(value.world) &&
    value.world.schemaVersion === '1.0'
  )
}

function event(value: unknown, runId: unknown): boolean {
  return (
    record(value) &&
    value.runId === runId &&
    Number.isInteger(value.eventSeq) &&
    finite(value.t) &&
    typeof value.message === 'string'
  )
}

function frame(value: unknown, runId: unknown): boolean {
  return (
    record(value) &&
    value.schemaVersion === '1.0' &&
    typeof runId === 'string' &&
    value.runId === runId &&
    Number.isInteger(value.seq) &&
    finite(value.t) &&
    Array.isArray(value.activeObstacles) &&
    numberFields(value.pose, ['x', 'y', 'theta']) &&
    numberFields(value.expectedPose, ['x', 'y', 'theta']) &&
    numberFields(value.odomPose, ['x', 'y', 'theta']) &&
    numberFields(value.error, ['positionM', 'headingRad', 'odomDriftM']) &&
    record(value.sensors) &&
    numberFields(value.sensors.battery, ['socPct']) &&
    numberFields(value.sensors.wheels, ['leftRadS', 'rightRadS']) &&
    record(value.sensors.lidar) &&
    Array.isArray(value.sensors.lidar.rangesM)
  )
}

/** Check the message discriminator and version before passing data to the live store. */
export function parseLiveMessage(input: string): WsMessage | null {
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    return null
  }
  if (!record(value)) return null
  switch (value.type) {
    case 'hello': {
      const active = value.activeRun
      if (
        !finite(value.simSpeed) ||
        !Array.isArray(value.events) ||
        (record(active) && !value.events.every((entry) => event(entry, active.id))) ||
        (active !== null && !run(active)) ||
        (value.snapshotFrame !== null &&
          (!record(active) || !frame(value.snapshotFrame, active.id)))
      ) {
        return null
      }
      break
    }
    case 'run_started':
      if (!run(value.run)) return null
      break
    case 'frame':
      if (!frame(value.frame, value.runId)) return null
      break
    case 'event':
      if (typeof value.runId !== 'string' || !event(value.event, value.runId)) return null
      break
    case 'run_finished':
      if (
        !run(value.run) ||
        !record(value.summary) ||
        !numberFields(value.summary, ['durationS', 'distanceM', 'maxPositionErrorM']) ||
        !numberFields(value.summary.eventCounts, ['info', 'warning', 'critical'])
      ) {
        return null
      }
      break
    default:
      return null
  }
  return value as unknown as WsMessage
}
