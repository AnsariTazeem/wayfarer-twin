import type {
  ErrorEnvelope,
  FramesResponse,
  HealthResponse,
  RestartRunRequest,
  RunDetail,
  RunListItem,
  ScenarioInfo,
  SimStartResponse,
  SimStatus,
  SimStopResponse,
  StartRunRequest,
  SpeedResponse,
  WorldSnapshot,
} from '../types/generated'

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function sendRequest(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  headers.set('Accept', 'application/json')
  if (init?.body !== undefined) headers.set('Content-Type', 'application/json')

  let response: Response
  try {
    response = await fetch(path, { ...init, headers })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network request failed'
    throw new ApiError(0, 'network_error', message)
  }

  if (!response.ok) {
    let code = 'internal_error'
    let message = `Request failed with status ${response.status}`
    try {
      const body = (await response.json()) as Partial<ErrorEnvelope>
      if (body.error?.code) code = body.error.code
      if (body.error?.message) message = body.error.message
    } catch {
      /* keep the fallback message when the body is not the shared envelope */
    }
    throw new ApiError(response.status, code, message)
  }

  return response
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return (await (await sendRequest(path, init)).json()) as T
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),
  world: () => request<WorldSnapshot>('/api/world'),
  scenarios: () => request<ScenarioInfo[]>('/api/scenarios'),
  simStatus: () => request<SimStatus>('/api/sim/status'),
  startRun: (payload: StartRunRequest) =>
    request<SimStartResponse>('/api/sim/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  restartRun: (payload: RestartRunRequest) =>
    request<SimStartResponse>('/api/sim/restart', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  setSpeed: (speed: number) =>
    request<SpeedResponse>('/api/sim/speed', { method: 'POST', body: JSON.stringify({ speed }) }),
  stopRun: () => request<SimStopResponse>('/api/sim/stop', { method: 'POST' }),
  listRuns: () => request<RunListItem[]>('/api/runs'),
  getRun: (runId: string) => request<RunDetail>(`/api/runs/${encodeURIComponent(runId)}`),
  async deleteRun(runId: string): Promise<void> {
    const response = await sendRequest(`/api/runs/${encodeURIComponent(runId)}`, {
      method: 'DELETE',
    })
    if (response.status !== 204) {
      throw new ApiError(
        response.status,
        'invalid_response',
        'The archive did not confirm the deletion.',
      )
    }
  },
  getFrames: (runId: string) =>
    request<FramesResponse>(`/api/runs/${encodeURIComponent(runId)}/frames`),
}
