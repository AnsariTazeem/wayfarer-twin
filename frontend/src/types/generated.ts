/**
 * Generated from backend/app/schema/contracts-v1.0.json.
 * Do not edit by hand: run `npm run gen:types` after changing a contract model.
 */

export type WayfarerContracts =
  | TelemetryFrame
  | Event
  | RunMeta
  | RunSummary
  | RunDetail
  | RunListItem
  | ScenarioInfo
  | WorldSnapshot
  | LidarSpec
  | ErrorEnvelope
  | ExportBundle
  | AccessSessionResponse
  | AccessTicketResponse
  | StartRunRequest
  | RestartRunRequest
  | SpeedRequest
  | HealthResponse
  | SimStartResponse
  | SimStopResponse
  | SpeedResponse
  | SimStatus
  | FramesResponse
  | OkResponse
  | HelloMessage
  | RunStartedMessage
  | FrameMessage
  | EventMessage
  | RunFinishedMessage
export type LidarData = {
  drops: number
  frontRangeM: number | null
  minRangeM: number | null
  /**
   * @maxItems 240
   */
  rangesM: number[]
  valid: boolean
}
export type FrameStatus =
  'moving' | 'turning' | 'blocked' | 'returning' | 'docking' | 'docked' | 'aborted'
export type EventSeverity = 'info' | 'warning' | 'critical'
export type EventType =
  | 'RUN_STARTED'
  | 'WAYPOINT_REACHED'
  | 'WHEEL_SLIP'
  | 'TRACTION_RESTORED'
  | 'OBSTACLE_APPEARED'
  | 'OBSTACLE_DETECTED'
  | 'PATH_CLEAR'
  | 'LIDAR_DROPPED'
  | 'IMU_BIAS_HIGH'
  | 'TEMP_WARN'
  | 'MOTOR_DERATE'
  | 'LOW_BATTERY'
  | 'RETURNING_TO_DOCK'
  | 'RUN_COMPLETED'
  | 'RUN_ABORTED'
export type ScenarioDifficulty = 'Nominal' | 'Moderate' | 'Challenging' | 'Severe'
export type RunStatus = 'running' | 'completed' | 'aborted'
export type WaypointKind = 'dock' | 'waypoint'
export type SummaryStatus = 'completed' | 'aborted'
export type ErrorCode =
  | 'scenario_not_found'
  | 'access_denied'
  | 'origin_denied'
  | 'rate_limited'
  | 'capacity_reached'
  | 'guest_run_limit'
  | 'invalid_request'
  | 'run_not_found'
  | 'run_active'
  | 'no_active_run'
  | 'internal_error'

export interface TelemetryFrame {
  activeObstacles: string[]
  commanded: Twist
  error: ErrorMetrics
  expectedPose: Pose
  odomPose: Pose
  pose: Pose
  robotId: 'RIL-ROVER-01'
  runId: string
  schemaVersion: '1.0'
  sensors: Sensors
  seq: number
  status: FrameStatus
  t: number
  targetWaypoint: number
  velocity: Twist
  wallTime: string
}
export interface Twist {
  omega: number
  v: number
}
export interface ErrorMetrics {
  headingRad: number
  odomDriftM: number
  positionM: number
}
export interface Pose {
  theta: number
  x: number
  y: number
}
export interface Sensors {
  battery: BatteryData
  imu: ImuData
  lidar: LidarData
  wheels: WheelsData
}
export interface BatteryData {
  currentA: number
  powerW: number
  socPct: number
  temperatureC: number
  voltageV: number
}
export interface ImuData {
  ax: number
  ay: number
  bias: number
  yawRate: number
}
export interface WheelsData {
  leftRadS: number
  rightRadS: number
  tractionL: number
  tractionR: number
}
export interface Event {
  data: {
    [k: string]: string | number | boolean
  }
  eventSeq: number
  message: string
  runId: string
  severity: EventSeverity
  t: number
  type: EventType
}
export interface RunMeta {
  durationS: number | null
  endedAt: string | null
  id: string
  lidarSpec: LidarSpec
  robotId: 'RIL-ROVER-01'
  scenario: ScenarioInfo
  scenarioId: string
  scenarioName: string
  schemaVersion: '1.0'
  seed: number
  speed: number
  startedAt: string
  status: RunStatus
  world: WorldSnapshot
}
export interface LidarSpec {
  angleEndDeg: number
  angleStartDeg: number
  fovDeg: number
  maxRangeM: number
  rays: number
  updateHz: number
}
export interface ScenarioInfo {
  description: string
  difficulty: ScenarioDifficulty
  estimatedDurationS: number
  id: string
  name: string
  observe: string[]
  subtitle: string
  tags: string[]
}
export interface WorldSnapshot {
  arena: Arena
  dock: Dock
  features: WorldFeatures
  lidarSpec: LidarSpec
  obstacles: (BoxObstacle | CylinderObstacle)[]
  robot: RobotSpec
  routeOrder: number[]
  schemaVersion: '1.0'
  waypoints: Waypoint[]
}
export interface Arena {
  depthM: number
  innerDepthM: number
  innerWidthM: number
  wallHeightM: number
  wallThicknessM: number
  widthM: number
}
export interface Dock {
  radiusM: number
  theta: number
  x: number
  y: number
}
export interface WorldFeatures {
  dynamicObstacles: BoxObstacle[]
  slipPatch: SlipPatch | null
}
export interface BoxObstacle {
  depthM: number
  heightM: number
  id: string
  kind: 'box'
  mobile: boolean
  rotationDeg: number
  widthM: number
  x: number
  y: number
}
export interface SlipPatch {
  id: string
  traction: number
  xMax: number
  xMin: number
  yMax: number
  yMin: number
  yawDisturbance: number
}
export interface CylinderObstacle {
  heightM: number
  id: string
  kind: 'cylinder'
  mobile: boolean
  radiusM: number
  x: number
  y: number
}
export interface RobotSpec {
  chassis: Chassis
  id: 'RIL-ROVER-01'
  lidarMount: LidarMount
  maxSpeedMps: number
  name: string
  trackWidthM: number
  wheelRadiusM: number
  wheelWidthM: number
}
export interface Chassis {
  heightM: number
  lengthM: number
  widthM: number
}
export interface LidarMount {
  forwardM: number
  heightM: number
}
export interface Waypoint {
  index: number
  kind: WaypointKind
  name: string
  x: number
  y: number
}
export interface RunSummary {
  distanceM: number
  durationS: number
  eventCounts: EventCounts
  expectedDistanceM: number
  finalBatteryPct: number
  lidarDrops: number
  maxHeadingErrorDeg: number
  maxImuBiasRadS: number
  maxOdomDriftM: number
  maxPositionErrorM: number
  maxTempC: number
  meanPositionErrorM: number
  minBatteryPct: number
  peakCurrentA: number
  rmsePositionErrorM: number
  status: SummaryStatus
  waypointsReached: number
}
export interface EventCounts {
  critical: number
  info: number
  warning: number
}
export interface RunDetail {
  durationS: number | null
  endedAt: string | null
  events: Event[]
  id: string
  lidarSpec: LidarSpec
  robotId: 'RIL-ROVER-01'
  scenario: ScenarioInfo
  scenarioId: string
  scenarioName: string
  schemaVersion: '1.0'
  seed: number
  speed: number
  startedAt: string
  status: RunStatus
  summary: RunSummary | null
  world: WorldSnapshot
}
export interface RunListItem {
  durationS: number | null
  endedAt: string | null
  id: string
  robotId: 'RIL-ROVER-01'
  scenarioId: string
  scenarioName: string
  seed: number
  startedAt: string
  status: RunStatus
  summary: RunSummary | null
}
export interface ErrorEnvelope {
  error: ErrorDetail
}
export interface ErrorDetail {
  code: ErrorCode
  message: string
}
export interface ExportBundle {
  exportedAt: string
  formatVersion: '1.0'
  frames: TelemetryFrame[]
  run: RunDetail
}
export interface AccessSessionResponse {
  expiresAt: string
  token: string
}
export interface AccessTicketResponse {
  ticket: string
}
export interface StartRunRequest {
  scenarioId: string
  seed?: number | null
  speed?: number | null
}
export interface RestartRunRequest {
  runId: string
}
export interface SpeedRequest {
  speed: number
}
export interface HealthResponse {
  engineRunning: boolean
  runId: string | null
  status: 'ok'
}
export interface SimStartResponse {
  run: RunMeta
}
export interface SimStopResponse {
  ok: true
  runId: string | null
}
export interface SpeedResponse {
  speed: number
}
export interface SimStatus {
  runId: string | null
  running: boolean
  scenarioId: string | null
  simTimeS: number | null
  speed: number
}
export interface FramesResponse {
  frames: TelemetryFrame[]
  runId: string
}
export interface OkResponse {
  ok: true
}
export interface HelloMessage {
  activeRun: RunMeta | null
  events: Event[]
  simSpeed: number
  simStatus: SimStatus
  snapshotFrame: TelemetryFrame | null
  type: 'hello'
}
export interface RunStartedMessage {
  run: RunMeta
  type: 'run_started'
}
export interface FrameMessage {
  frame: TelemetryFrame
  runId: string
  type: 'frame'
}
export interface EventMessage {
  event: Event
  runId: string
  type: 'event'
}
export interface RunFinishedMessage {
  run: RunMeta
  summary: RunSummary
  type: 'run_finished'
}
