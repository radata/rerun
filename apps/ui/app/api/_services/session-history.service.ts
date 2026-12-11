import { assertAgentAccess, type Actor } from '@/app/api/_auth/access'
import { resolveAgentTarget } from '@/app/api/_services/chat.service'
import { routineFilter, sourcesOf, type HistoryOptions, type SessionHistoryFilter } from '@/lib/chat/history-filter'
import { sanitizeIlike } from '@/lib/search/ilike'
import { listSessions } from '@/lib/engine/client'
import type { EngineSession, SessionSource } from '@/lib/engine/types'
import { agentKindPolicy, CONVERSATION_LIST_MAX, isUuid, sessionStatusSchema, type AgentKind, type SessionHistoryEntry, type SessionHistoryPage, type SessionKind, type SessionOutcome, type SessionStatus } from '@rerun/contracts'
import type { Database } from '@/app/api/database.types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

// The engine's status of an archived session, as `GET /agents/:id/sessions` lists it.
const ENGINE_SESSION_ARCHIVED = 'archived'

const HISTORY_COLUMNS = ['id', 'title', 'status', 'updated_at', 'created_at', 'engine_session_id', 'origin_agent_id', 'source', 'automation_name', 'outcome', 'kind', 'first_message', 'archived_at', 'channel', 'limit_resumes_at'] as const

export const NOT_ARCHIVED = { archived_at: { isNull: true } } as const

// PostgREST caps a select at 1000 rows, and a busy coworker runs thousands of routines: the history
// is read a page of the newest threads of the filter at a time.
export const SESSION_HISTORY_LIMIT = CONVERSATION_LIST_MAX

// The conversations of a coworker a caller reads: all of them, or for a coworker whose
// conversations are each member's own, the caller's alone (none for a caller who is no member).
export function ownerFilterOf(agent: { kind: AgentKind }, caller: Actor): { filter: { owner_user_id?: string } } | null {
    if (agentKindPolicy(agent.kind).conversations === 'shared') return { filter: {} }
    return caller.kind === 'user' ? { filter: { owner_user_id: caller.userId } } : null
}

// Session history for an agent: Supabase-mirrored sessions merged with
// engine-only sessions that were initiated by another agent (call_agent),
// so those show up in the history like regular ones until adopted.
// `routine` keeps the runs of one routine, `query` the threads whose title, routine or first message holds it.
export async function listAgentSessions(agentId: string, actor?: Actor, filter: SessionHistoryFilter = 'all', before?: string, options: HistoryOptions = {}, limit = SESSION_HISTORY_LIMIT): Promise<SessionHistoryPage> {
    const { actor: caller, agent } = await assertAgentAccess(agentId, 'use', actor)
    const owner = ownerFilterOf(agent, caller)
    if (!owner) return { entries: [], before: null }
    // The engine's unmirrored sessions belong to whoever started them: a coworker whose conversations
    // are each member's own lists none of them.
    const perMember = owner.filter.owner_user_id !== undefined

    const supabase = createServiceRoleClient()
    const sources = sourcesOf(filter)
    // Only `call_agent` opens a session on the engine alone, always with the source `agent`: a filter
    // that leaves it out has nothing to ask the Box for.
    const readsEngine = !options.routine && (!sources || sources.includes('agent'))
    const needle = options.query ? sanitizeIlike(options.query) : ''
    const searched = needle ? { or: { title: { ilike: `%${needle}%` }, automation_name: { ilike: `%${needle}%` }, first_message: { ilike: `%${needle}%` } } } : {}

    const [threads, general, target] = await Promise.all([
        selectMany(supabase, 'sessions', HISTORY_COLUMNS, { agent_id: agent.id, ...owner.filter, kind: 'thread', ...NOT_ARCHIVED, source: sources, updated_at: before ? { lte: before } : undefined, ...routineFilter(options.routine), ...searched }, { column: 'updated_at', ascending: false }, limit),
        filter === 'all' && !before && !needle ? selectMany(supabase, 'sessions', HISTORY_COLUMNS, { agent_id: agent.id, ...owner.filter, kind: 'general' }) : { data: [], error: null },
        readsEngine && !perMember ? resolveAgentTarget(agentId, 'use', caller).catch(() => null) : null,
    ])
    if (threads.error) throw threads.error
    const threadRows = threads.data ?? []
    const supabaseRows = [...(general.data ?? []), ...threadRows]

    const engineSessions = (target ? await listSessions(target.conn, target.engineAgentId).catch(() => []) : []).filter(s => !needle || s.title.toLowerCase().includes(needle.toLowerCase()))
    const unmirrored = await engineOnlySessions(supabase, agent.id, engineSessions, threadRows, sources, before, limit)

    const engineOriginIds = [...new Set(unmirrored.map(s => s.originAgentId).filter((v): v is string => !!v))]
    const supabaseOriginIds = [...new Set(supabaseRows.map(r => r.origin_agent_id).filter((v): v is string => !!v))]

    const byEngineId = new Map<string, { id: string; name: string }>()
    if (engineOriginIds.length > 0) {
        const { data } = await selectMany(supabase, 'agents', ['id', 'engine_agent_id', 'name'] as const, { workspace_id: caller.workspaceId, engine_agent_id: { in: engineOriginIds } })
        for (const a of data ?? []) if (a.engine_agent_id) byEngineId.set(a.engine_agent_id, { id: a.id, name: a.name })
    }

    const namesById = await originNames(supabase, supabaseOriginIds)

    const entries: SessionHistoryEntry[] = [
        ...supabaseRows.map(r => historyEntryOf(r, agentId, namesById)),
        ...unmirrored.map(s => ({
            id: null,
            agentId,
            engineSessionId: s.id,
            title: s.title,
            // The engine's own status only says the session exists ('open'); nothing runs on it
            // from the hub's point of view until it is adopted.
            status: sessionStatusSchema.catch('idle').parse(s.status),
            updatedAt: s.updatedAt,
            source: s.source,
            originAgentId: s.originAgentId ? (byEngineId.get(s.originAgentId)?.id ?? null) : null,
            originAgentName: s.originAgentId ? (byEngineId.get(s.originAgentId)?.name ?? 'another coworker') : null,
            automationName: null,
            outcome: null,
            kind: 'thread' as const,
            createdAt: s.createdAt,
            firstMessage: null,
            archivedAt: null,
            fromSlack: false,
            limitResumesAt: null,
        })),
    ]

    const byNewest = (a: SessionHistoryEntry, b: SessionHistoryEntry) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    const allThreads = entries.filter(entry => entry.kind !== 'general').sort(byNewest)
    const newestThreads = allThreads.slice(0, limit)
    // What the cut leaves out is older than the last thread kept, so the next page brings it back.
    const hasOlder = threadRows.length === limit || allThreads.length > limit
    return {
        entries: [...entries.filter(entry => entry.kind === 'general'), ...newestThreads].sort(byNewest),
        before: hasOlder ? (newestThreads.at(-1)?.updatedAt ?? null) : null,
    }
}

type HistoryRow = { id: string; engine_session_id: string; title: string; status: SessionStatus; updated_at: string; source: SessionSource | null; origin_agent_id: string | null; automation_name: string | null; outcome: SessionOutcome | null; kind: SessionKind; created_at: string; first_message: string | null; archived_at: string | null; channel: string | null; limit_resumes_at: string | null }

function historyEntryOf(r: HistoryRow, agentId: string, namesById: Map<string, string>): SessionHistoryEntry {
    return {
        id: r.id,
        agentId,
        engineSessionId: r.engine_session_id,
        title: r.title,
        status: r.status,
        updatedAt: r.updated_at,
        source: (r.source ?? 'dashboard') as SessionSource,
        originAgentId: r.origin_agent_id,
        originAgentName: r.origin_agent_id ? (namesById.get(r.origin_agent_id) ?? 'another coworker') : null,
        automationName: r.automation_name,
        outcome: r.outcome,
        kind: r.kind,
        createdAt: r.created_at,
        firstMessage: r.first_message,
        archivedAt: r.archived_at,
        fromSlack: !!r.channel?.startsWith('slack:'),
        limitResumesAt: r.limit_resumes_at,
    }
}

export async function originNames(supabase: SupabaseClient<Database>, originIds: string[]): Promise<Map<string, string>> {
    const namesById = new Map<string, string>()
    if (originIds.length === 0) return namesById
    const { data } = await selectMany(supabase, 'agents', ['id', 'name'] as const, { id: { in: originIds } })
    for (const a of data ?? []) namesById.set(a.id, a.name)
    return namesById
}

// The engine's sessions another coworker opened on this one that have no row yet, within the page:
// not newer than `before`, and not older than its oldest row when the page is full (the next one
// reads those). The page leaves the archived rows out, so the candidates are always checked against
// the table rather than against the page: an archived one would otherwise come back as unmirrored.
async function engineOnlySessions(supabase: SupabaseClient<Database>, agentId: string, engineSessions: EngineSession[], page: { engine_session_id: string; updated_at: string }[], sources: SessionSource[] | undefined, before: string | undefined, limit: number): Promise<EngineSession[]> {
    const onPage = new Set(page.map(row => row.engine_session_id))
    const newest = before ? new Date(before).getTime() : Infinity
    const candidates = engineSessions.filter(s => s.originAgentId && s.status !== ENGINE_SESSION_ARCHIVED && !onPage.has(s.id) && (!sources || sources.includes(s.source)) && new Date(s.updatedAt).getTime() <= newest)
    const pageFull = page.length === limit
    if (candidates.length === 0) return candidates

    const oldest = pageFull ? Math.min(...page.map(row => new Date(row.updated_at).getTime())) : -Infinity
    const inWindow = candidates
        .filter(s => new Date(s.updatedAt).getTime() >= oldest)
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        .slice(0, limit)
    if (inWindow.length === 0) return []
    const { data, error } = await selectMany(supabase, 'sessions', ['engine_session_id'] as const, { agent_id: agentId, engine_session_id: inWindow.map(s => s.id) })
    if (error) throw error
    const mirrored = new Set((data ?? []).map(row => row.engine_session_id))
    return inWindow.filter(s => !mirrored.has(s.id))
}

// One conversation of a coworker as its history lists it, for the app to know the one on screen
// however far back it sits. Null when it is not one of the caller's conversations of that coworker.
export async function historyEntryById(agentId: string, actor: Actor, id: string): Promise<SessionHistoryEntry | null> {
    if (!isUuid(id)) return null
    const { actor: caller, agent } = await assertAgentAccess(agentId, 'use', actor)
    const owner = ownerFilterOf(agent, caller)
    if (!owner) return null
    const supabase = createServiceRoleClient()
    const { data, error } = await selectMaybeSingle(supabase, 'sessions', HISTORY_COLUMNS, { id, agent_id: agent.id, ...owner.filter, ...NOT_ARCHIVED })
    if (error) throw error
    if (!data) return null
    const namesById = await originNames(supabase, data.origin_agent_id ? [data.origin_agent_id] : [])
    return historyEntryOf(data, agentId, namesById)
}

// The archived threads of a coworker, newest first, for the folded section at the bottom of its list,
// with how many there are in all.
export async function listArchivedAgentSessions(agentId: string, actor?: Actor): Promise<{ entries: SessionHistoryEntry[]; total: number }> {
    const { actor: caller, agent } = await assertAgentAccess(agentId, 'use', actor)
    const owner = ownerFilterOf(agent, caller)
    if (!owner) return { entries: [], total: 0 }
    const supabase = createServiceRoleClient()
    const archived = { agent_id: agent.id, ...owner.filter, kind: 'thread', archived_at: { notNull: true } } as const
    const [rows, counted] = await Promise.all([selectMany(supabase, 'sessions', HISTORY_COLUMNS, archived, { column: 'updated_at', ascending: false }, SESSION_HISTORY_LIMIT), selectCount(supabase, 'sessions', archived)])
    if (rows.error) throw rows.error
    if (counted.error) throw counted.error
    const data = rows.data ?? []
    const namesById = await originNames(supabase, [...new Set(data.map(r => r.origin_agent_id).filter((v): v is string => !!v))])
    return { entries: data.map(r => historyEntryOf(r, agentId, namesById)), total: counted.data ?? data.length }
}
