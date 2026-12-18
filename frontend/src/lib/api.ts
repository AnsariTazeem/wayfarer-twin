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

type HostedTransport = {
  origin: string
  getToken?: () => string | null
  signal?: AbortSignal
  onUnauthorized?: () => void
}

async function sendRequest(
  path: string,
  init?: RequestInit,
  hosted?: HostedTransport,
): Promise<Response> {
  const headers = new Headers(init?.headers)
  headers.set('Accept', 'application/json')
  if (init?.body !== undefined) headers.set('Content-Type', 'application/json')

  let hostedInit: RequestInit | undefined
  if (hosted) {
    const token = hosted.getToken?.()
    if (hosted.getToken && !token)
      throw new ApiError(401, 'access_denied', 'The simulator session is unavailable.')
    if (token) headers.set('Authorization', 'Bearer ' + token)
    hostedInit = {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal:
        hosted.signal && init?.signal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([hosted.signal, init.signal])
          : (hosted.signal ?? init?.signal),
    }
  }

  let response: Response
  try {
    response = await fetch(hosted ? hosted.origin + path : path, {
      ...init,
      ...hostedInit,
      headers,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network request failed'
    throw new ApiError(0, 'network_error', message)
  }

  if (!response.ok) {
    if (response.status === 401) hosted?.onUnauthorized?.()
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

export function createApi(hosted?: HostedTransport) {
  const send = (path: string, init?: RequestInit) => sendRequest(path, init, hosted)
  const request = async <T>(path: string, init?: RequestInit) =>
    (await (await send(path, init)).json()) as T
  return {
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
      const response = await send(`/api/runs/${encodeURIComponent(runId)}`, {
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
    async getExport(runId: string): Promise<Blob> {
      return (await send(`/api/runs/${encodeURIComponent(runId)}/export`)).blob()
    },
    socketTicket: (signal: AbortSignal) =>
      request<{ ticket: string }>('/api/access/ws-ticket', { method: 'POST', signal }),
  }
}

export const HOSTED_SOCKET_PROTOCOL = 'wayfarer.v1'
export type SimulatorApi = ReturnType<typeof createApi>
export const api = createApi()

export async function openHostedSession(origin: string, signal: AbortSignal): Promise<unknown> {
  const response = await sendRequest('/api/access/session', { method: 'POST', signal }, { origin })
  return response.json()
}

export async function revokeHostedSession(origin: string, token: string): Promise<void> {
  await sendRequest(
    '/api/access/logout',
    { method: 'POST', keepalive: true },
    {
      origin,
      getToken: () => token,
    },
  )
}
