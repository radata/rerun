import { agentArchivePlanSchema, agentDuplicateResultSchema, agentImportResultSchema, type AgentArchivePlan, type AgentDuplicateResult, type AgentImportResult } from '@rerun/contracts'

import {
    engineActivatedAutomationsSchema,
    engineAgentDetailSchema,
    engineAgentKeysListSchema,
    engineMcpServerStatusListSchema,
    engineToolsListSchema,
    type EngineAgentConfigPatch,
    type EngineAgentDetail,
    type EngineConnection,
    type EngineMcpServer,
    type EngineMcpServerStatus,
    type EngineToolFamily,
} from '../types'
import { withEffortForEngine } from './capabilities'
import { EngineRequestError } from './errors'
import { ARCHIVE_TIMEOUT_MS, authHeaders, buildHeaders, fetchEngine, refusedRequest, request } from './http'

// The config is a patch, not a full set: the engine parses it with agentConfigSchema.partial(),
// so a partial tools / selfImprovement is completed from the engine's own defaults. That is what
// lets a template say "shell off" without freezing today's value of every other flag.
export async function createAgent(conn: EngineConnection, params: { config: EngineAgentConfigPatch & { name: string }; soul?: string; install?: string; keys?: Record<string, string> }): Promise<EngineAgentDetail> {
    const body = { ...params, config: await withEffortForEngine(conn, params.config) }
    return request(conn, '/agents', { method: 'POST', body: JSON.stringify(body) }, d => engineAgentDetailSchema.parse(d))
}

export async function getAgent(conn: EngineConnection, id: string): Promise<EngineAgentDetail> {
    return request(conn, `/agents/${encodeURIComponent(id)}`, { method: 'GET' }, d => engineAgentDetailSchema.parse(d))
}

// API variables / secrets are stored in the agent's .env on the engine. Only key
// names are ever returned (values stay server-side); updates merge set/remove.
// `engineKeys` are the RERUN_* names the engine resolves from its own process env;
// engines predating the field simply omit it.
export async function getAgentKeys(conn: EngineConnection, id: string): Promise<{ keys: string[]; engineKeys: string[] }> {
    return request(conn, `/agents/${encodeURIComponent(id)}/keys`, { method: 'GET' }, d => {
        const parsed = engineAgentKeysListSchema.parse(d)
        return { keys: parsed.keys, engineKeys: parsed.engineKeys ?? [] }
    })
}

export async function updateAgentKeys(conn: EngineConnection, id: string, body: { set?: Record<string, string>; remove?: string[] }): Promise<string[]> {
    return request(conn, `/agents/${encodeURIComponent(id)}/keys`, { method: 'PATCH', body: JSON.stringify(body) }, d => engineAgentKeysListSchema.parse(d).keys)
}

export async function patchAgent(conn: EngineConnection, id: string, patch: EngineAgentConfigPatch & { soul?: string; install?: string }): Promise<EngineAgentDetail> {
    return request(conn, `/agents/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(await withEffortForEngine(conn, patch)) }, d => engineAgentDetailSchema.parse(d))
}

// Switches on the schedules and webhooks a captured agent arrived with. The engine does it by
// itself when an agent needs no setup, and when the agent closes its own install: this is the host
// side of the same thing, for an install the user skipped.
export async function activateAgentAutomations(conn: EngineConnection, id: string): Promise<{ schedules: string[]; triggers: string[] }> {
    return request(conn, `/agents/${encodeURIComponent(id)}/automations/activate`, { method: 'POST' }, d => engineActivatedAutomationsSchema.parse(d))
}

// mcpServers are edited via deltas so concurrent installs/edits never clobber each other:
// the engine does the read-merge-write atomically under a per-agent lock.
export async function patchMcpServers(conn: EngineConnection, id: string, body: { upsert?: EngineMcpServer[]; remove?: string[] }): Promise<EngineAgentDetail> {
    return request(conn, `/agents/${encodeURIComponent(id)}/mcp-servers`, { method: 'PATCH', body: JSON.stringify(body) }, d => engineAgentDetailSchema.parse(d))
}

// OAuth token bundle for an mcp server, stored in the engine token store (never in
// Supabase). The engine injects it as a bearer at connect time and refreshes it via the
// stored tokenEndpoint/clientId.
export type McpTokenBundle = {
    accessToken: string
    refreshToken?: string
    expiresAt?: number
    scope?: string
    tokenEndpoint?: string
    clientId?: string
    clientSecret?: string
    resource?: string
    obtainedAt?: number
}

export async function putMcpToken(conn: EngineConnection, agentId: string, serverName: string, token: McpTokenBundle): Promise<void> {
    await request(conn, `/agents/${encodeURIComponent(agentId)}/mcp/${encodeURIComponent(serverName)}/token`, { method: 'PUT', body: JSON.stringify(token) }, () => null)
}

export async function deleteMcpToken(conn: EngineConnection, agentId: string, serverName: string): Promise<void> {
    await request(conn, `/agents/${encodeURIComponent(agentId)}/mcp/${encodeURIComponent(serverName)}/token`, { method: 'DELETE' }, () => null)
}

// Each server is dialed for real, so this runs to the engine's own probe deadline plus margin. Null
// from an engine that predates the route: the caller has no status to show, not an error.
export async function getMcpServerStatuses(conn: EngineConnection, agentId: string, names: string[]): Promise<EngineMcpServerStatus[] | null> {
    const query = new URLSearchParams(names.map(name => ['name', name])).toString()
    try {
        return await request(conn, `/agents/${encodeURIComponent(agentId)}/mcp-servers/status?${query}`, { method: 'GET', signal: AbortSignal.timeout(20_000) }, d => engineMcpServerStatusListSchema.parse(d).servers)
    } catch (e) {
        if (e instanceof EngineRequestError && e.status === 404) return null
        throw e
    }
}

// Per-agent tool catalog: families with descriptions, enabled state, and the
// individual tools each family exposes. Drives the tools panel.
export async function listAgentTools(conn: EngineConnection, agentId: string): Promise<EngineToolFamily[]> {
    return request(conn, `/agents/${encodeURIComponent(agentId)}/tools`, { method: 'GET' }, d => engineToolsListSchema.parse(d).families)
}

// A template captures the agent's folder rather than re-describing it. The plan is what the
// folder looks like before it is tarred: it drives the admin's security review and the
// editorial projection, so nothing here ever has to open the archive.
function excludeQuery(exclude: string[]): string {
    const qs = new URLSearchParams()
    for (const path of exclude) qs.append('exclude', path)
    const query = qs.toString()
    return query ? `?${query}` : ''
}

export async function planAgentArchive(conn: EngineConnection, agentId: string, exclude: string[] = []): Promise<AgentArchivePlan> {
    return request(conn, `/agents/${encodeURIComponent(agentId)}/archive/plan${excludeQuery(exclude)}`, { method: 'GET', signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS) }, d => agentArchivePlanSchema.parse(d))
}

// Streamed rather than parsed: the caller pipes it straight into private storage.
export async function fetchAgentArchive(conn: EngineConnection, agentId: string, exclude: string[] = []): Promise<Response> {
    return fetchEngine(`${conn.baseUrl}/agents/${encodeURIComponent(agentId)}/archive${excludeQuery(exclude)}`, { method: 'GET', headers: authHeaders(conn), signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS) })
}

// The tarball is the body rather than a multipart field, so it travels from private storage to
// the engine without being copied into a form. The engine allocates the id and answers with what
// the copy is missing: `.env` keys to fill in and MCP servers to re-authorize. `rerunTexts`: the archive
// is one of Rerun's own templates, whose texts the engine says under the workspace's brand.
export async function importAgentArchive(conn: EngineConnection, archive: Blob, name: string, displayName: string, { rerunTexts = false }: { rerunTexts?: boolean } = {}): Promise<AgentImportResult> {
    const query = new URLSearchParams({ name, displayName, ...(rerunTexts ? { rerunTexts: '1' } : {}) })
    const res = await fetchEngine(`${conn.baseUrl}/agents/import?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/gzip', ...authHeaders(conn) }, body: archive, signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS) })
    if (!res.ok) throw await refusedRequest(res, 'POST', '/agents/import')
    return agentImportResultSchema.parse(await res.json())
}

// A copy of an agent onto the box it already lives on. Nothing is packed or uploaded: the source
// folder never leaves the engine, so the copy keeps its keys, its connectors and the model it was
// pinned to, none of which survive the archive round trip an import goes through.
export async function duplicateAgent(conn: EngineConnection, id: string, params: { name: string; displayName?: string }): Promise<AgentDuplicateResult> {
    return request(conn, `/agents/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: JSON.stringify(params), signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS) }, d => agentDuplicateResultSchema.parse(d))
}

export async function deleteAgent(conn: EngineConnection, id: string): Promise<void> {
    const res = await fetchEngine(`${conn.baseUrl}/agents/${encodeURIComponent(id)}`, { method: 'DELETE', headers: buildHeaders(conn) })
    if (!res.ok && res.status !== 404) throw await refusedRequest(res, 'DELETE', `/agents/${id}`)
}
