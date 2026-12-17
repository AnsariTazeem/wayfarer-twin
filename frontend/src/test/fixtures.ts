import type {
  Event,
  FramesResponse,
  Pose,
  RunDetail,
  RunListItem,
  RunMeta,
  RunSummary,
  ScenarioInfo,
  TelemetryFrame,
  WorldSnapshot,
} from '../types/generated'

export const TEST_RUN_ID = 'nominal-patrol-abc123'
export const TEST_STARTED_AT = '2026-12-17T10:00:00.000Z'

const LIDAR_SPEC = {
  rays: 240,
  fovDeg: 270,
  angleStartDeg: -135,
  angleEndDeg: 135,
  maxRangeM: 6.5,
  updateHz: 10,
}

export function makePose(overrides: Partial<Pose> = {}): Pose {
  return { x: -5.2, y: -3.1, theta: 0, ...overrides }
}

export function makeScenario(overrides: Partial<ScenarioInfo> = {}): ScenarioInfo {
  return {
    id: 'nominal-patrol',
    name: 'Nominal Patrol',
    subtitle: 'Healthy rover, clean dry floor',
    difficulty: 'Nominal',
    tags: ['baseline', 'patrol'],
    description: 'Baseline run on a clean, dry floor.',
    observe: ['Steady waypoint tracking'],
    estimatedDurationS: 56,
    ...overrides,
  }
}

export function makeWorld(): WorldSnapshot {
  return {
    schemaVersion: '1.0',
    arena: {
      widthM: 14,
      depthM: 9,
      innerWidthM: 13.7,
      innerDepthM: 8.7,
      wallThicknessM: 0.3,
      wallHeightM: 0.55,
    },
    robot: {
      id: 'RIL-ROVER-01',
      name: 'Wayfarer Mk II',
      chassis: { lengthM: 0.44, widthM: 0.36, heightM: 0.22 },
      wheelRadiusM: 0.085,
      trackWidthM: 0.36,
      wheelWidthM: 0.045,
      maxSpeedMps: 0.62,
      lidarMount: { forwardM: 0.1, heightM: 0.3 },
    },
    dock: { x: -5.2, y: -3.1, theta: 0, radiusM: 0.42 },
    waypoints: [
      { index: 0, name: 'Dock', x: -5.2, y: -3.1, kind: 'dock' },
      { index: 1, name: 'South Aisle', x: -1.2, y: -3.0, kind: 'waypoint' },
    ],
    routeOrder: [0, 1],
    obstacles: [],
    features: { slipPatch: null, dynamicObstacles: [] },
    lidarSpec: LIDAR_SPEC,
  }
}

export function makeFrame(seq = 0, overrides: Partial<TelemetryFrame> = {}): TelemetryFrame {
  const x = Number((-5.2 + 0.01 * seq).toFixed(4))
  return {
    schemaVersion: '1.0',
    runId: TEST_RUN_ID,
    robotId: 'RIL-ROVER-01',
    seq,
    t: Number((seq * 0.05).toFixed(4)),
    wallTime: TEST_STARTED_AT,
    status: 'moving',
    targetWaypoint: 1,
    pose: makePose({ x }),
    expectedPose: makePose({ x }),
    odomPose: makePose({ x, theta: Number((0.05 * seq).toFixed(4)) }),
    velocity: { v: 0.45, omega: 0.1 },
    commanded: { v: 0.45, omega: 0.1 },
    error: { positionM: 0.02, headingRad: 0.01, odomDriftM: 0.03 },
    sensors: {
      battery: { socPct: 99, voltageV: 25.2, currentA: 1.8, powerW: 45.36, temperatureC: 31.5 },
      imu: { yawRate: 0.1, ax: 0, ay: 0.05, bias: 0 },
      wheels: { leftRadS: 5, rightRadS: 5.5, tractionL: 1, tractionR: 1 },
      lidar: {
        valid: true,
        rangesM: Array.from({ length: 240 }, () => 6.5),
        minRangeM: 6.5,
        frontRangeM: 6.5,
        drops: 0,
      },
    },
    activeObstacles: [],
    ...overrides,
  }
}

export function makeSummary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    durationS: 1.0,
    status: 'completed',
    distanceM: 0.45,
    expectedDistanceM: 0.45,
    maxPositionErrorM: 0.03,
    meanPositionErrorM: 0.02,
    rmsePositionErrorM: 0.021,
    maxHeadingErrorDeg: 1.5,
    maxOdomDriftM: 0.04,
    finalBatteryPct: 99.0,
    minBatteryPct: 99.0,
    maxTempC: 31.6,
    peakCurrentA: 1.8,
    lidarDrops: 0,
    maxImuBiasRadS: 0,
    waypointsReached: 0,
    eventCounts: { info: 2, warning: 0, critical: 0 },
    ...overrides,
  }
}

export function makeRunMeta(overrides: Partial<RunMeta> = {}): RunMeta {
  return {
    schemaVersion: '1.0',
    id: TEST_RUN_ID,
    scenarioId: 'nominal-patrol',
    scenarioName: 'Nominal Patrol',
    robotId: 'RIL-ROVER-01',
    seed: 1,
    startedAt: TEST_STARTED_AT,
    endedAt: null,
    durationS: null,
    status: 'running',
    speed: 1.0,
    scenario: makeScenario(),
    lidarSpec: LIDAR_SPEC,
    world: makeWorld(),
    ...overrides,
  }
}

export function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    eventSeq: 0,
    runId: TEST_RUN_ID,
    type: 'RUN_STARTED',
    severity: 'info',
    t: 0,
    message: 'Run started — Nominal Patrol (seed 1)',
    data: { scenarioId: 'nominal-patrol', seed: 1 },
    ...overrides,
  }
}

export function makeRunListItem(overrides: Partial<RunListItem> = {}): RunListItem {
  return {
    id: TEST_RUN_ID,
    scenarioId: 'nominal-patrol',
    scenarioName: 'Nominal Patrol',
    robotId: 'RIL-ROVER-01',
    seed: 1,
    startedAt: TEST_STARTED_AT,
    endedAt: '2026-12-17T10:00:01.250Z',
    durationS: 1.0,
    status: 'completed',
    summary: makeSummary(),
    ...overrides,
  }
}

export function makeRunDetail(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    ...makeRunMeta(),
    endedAt: '2026-12-17T10:00:01.250Z',
    durationS: 1.0,
    status: 'completed',
    events: [
      makeEvent(),
      makeEvent({
        eventSeq: 1,
        type: 'RUN_COMPLETED',
        t: 1.0,
        message: 'Mission complete in 1.0 s — 0 waypoints reached',
        data: { durationS: 1.0, waypointsReached: 0 },
      }),
    ],
    summary: makeSummary(),
    ...overrides,
  }
}

export function makeFramesResponse(
  frames: TelemetryFrame[] = [makeFrame(0), makeFrame(1), makeFrame(2)],
): FramesResponse {
  return { runId: TEST_RUN_ID, frames }
}
