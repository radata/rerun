import {
    auditEventsResponseSchema,
    engineRewindSchema,
    usageRunsResponseSchema,
    type AuditEventInput,
    type AuditEventsResponse,
    type EngineRewind,
    type EngineRewindQuery,
    type UsageRunsQuery,
    type UsageRunsResponse,
} from '@rerun/contracts'

import {
    engineRunDetailSchema,
    engineRunsListSchema,
    engineRunStepsListSchema,
    engineStatsResponseSchema,
    engineToolCallsListSchema,
    engineUsageSchema,
    type EngineConnection,
    type EngineRun,
    type EngineRunDetail,
    type EngineRunStep,
    type EngineStatsPoint,
    type EngineStatsQuery,
    type EngineToolCall,
    type EngineUsageBucket,
} from '../types'
import { request } from './http'

const runPath = (agentId: string, runId: string) => `/agents/${encodeURIComponent(agentId)}/runs/${encodeURIComponent(runId)}`

export type RunFilter = { limit?: number; sessionId?: string; status?: EngineRun['status']; triggerSlug?: string }

// An engine that predates `session` / `status` ignores them and returns its most recent runs, so
// callers keep filtering what comes back.
export async function listRuns(conn: EngineConnection, agentId: string, { limit, sessionId, status, triggerSlug }: RunFilter = {}): Promise<EngineRun[]> {
    const params = new URLSearchParams()
    if (limit) params.set('limit', String(limit))
    if (sessionId) params.set('session', sessionId)
    if (status) params.set('status', status)
    if (triggerSlug) params.set('triggerSlug', triggerSlug)
    const qs = params.size > 0 ? `?${params}` : ''
    return request(conn, `/agents/${encodeURIComponent(agentId)}/runs${qs}`, { method: 'GET' }, d => engineRunsListSchema.parse(d).runs)
}

export async function getRun(conn: EngineConnection, agentId: string, runId: string): Promise<EngineRunDetail> {
    return request(conn, runPath(agentId, runId), { method: 'GET' }, d => engineRunDetailSchema.parse(d))
}

export async function getRunSteps(conn: EngineConnection, agentId: string, runId: string): Promise<EngineRunStep[]> {
    return request(conn, `${runPath(agentId, runId)}/steps`, { method: 'GET' }, d => engineRunStepsListSchema.parse(d).steps)
}

export async function getRunTools(conn: EngineConnection, agentId: string, runId: string): Promise<EngineToolCall[]> {
    return request(conn, `${runPath(agentId, runId)}/tools`, { method: 'GET' }, d => engineToolCallsListSchema.parse(d).tools)
}

export async function cancelRun(conn: EngineConnection, agentId: string, runId: string): Promise<void> {
    await request(conn, `${runPath(agentId, runId)}/cancel`, { method: 'POST' }, () => null)
}

export async function cancelSubRun(conn: EngineConnection, agentId: string, runId: string, taskId: string): Promise<void> {
    await request(conn, `${runPath(agentId, runId)}/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' }, () => null)
}

export async function getAgentUsage(conn: EngineConnection, agentId: string, range?: string): Promise<EngineUsageBucket[]> {
    const qs = range ? `?range=${encodeURIComponent(range)}` : ''
    return request(conn, `/agents/${encodeURIComponent(agentId)}/usage${qs}`, { method: 'GET' }, d => engineUsageSchema.parse(d).buckets)
}

// Every run of the machine's coworkers in a window, for the usage dashboard. `engineAgentIds` narrows
// it to the coworkers a member reaches, before the engine caps the list.
export async function listUsageRuns(conn: EngineConnection, query: UsageRunsQuery, engineAgentIds?: string[]): Promise<UsageRunsResponse> {
    const qs = new URLSearchParams({ from: query.from, to: query.to, ...(query.since ? { since: query.since } : {}), ...(engineAgentIds ? { agents: engineAgentIds.join(',') } : {}) })
    return request(conn, `/usage/runs?${qs}`, { method: 'GET' }, d => usageRunsResponseSchema.parse(d))
}

// A year of a busy machine is a lot of rows to add up: the Rewind waits longer than a usual call.
const REWIND_TIMEOUT_MS = 45_000

// What every coworker of the machine did in a window, for the yearly Rewind.
export async function readEngineRewind(conn: EngineConnection, query: EngineRewindQuery): Promise<EngineRewind> {
    const qs = new URLSearchParams({ from: query.from, to: query.to })
    return request(conn, `/rewind?${qs}`, { method: 'GET', signal: AbortSignal.timeout(REWIND_TIMEOUT_MS) }, d => engineRewindSchema.parse(d))
}

// One line of the workspace's audit log, written where the action happened.
export async function recordAuditEvent(conn: EngineConnection, event: AuditEventInput): Promise<void> {
    await request(conn, '/audit/events', { method: 'POST', body: JSON.stringify(event) }, () => undefined)
}

export async function listAuditEvents(conn: EngineConnection, range: { from: string; to: string }): Promise<AuditEventsResponse> {
    return request(conn, `/audit/events?${new URLSearchParams(range)}`, { method: 'GET' }, d => auditEventsResponseSchema.parse(d))
}

export async function getAgentStats(conn: EngineConnection, agentId: string, query: EngineStatsQuery): Promise<EngineStatsPoint[]> {
    const qs = new URLSearchParams({
        dataset: query.dataset,
        metric: query.metric,
        groupBy: query.groupBy,
        range: query.range,
        ...(query.status ? { status: query.status } : {}),
    })
    return request(conn, `/agents/${encodeURIComponent(agentId)}/stats?${qs}`, { method: 'GET' }, d => engineStatsResponseSchema.parse(d).points)
}
