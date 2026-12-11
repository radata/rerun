import { actorFromContext, assertAgentAccess, type Actor } from '@/app/api/_auth/access'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { NOT_ARCHIVED, originNames, ownerFilterOf } from '@/app/api/_services/session-history.service'
import { routineFilter } from '@/lib/chat/history-filter'
import type { SessionSource } from '@/lib/engine/types'
import { sourcesOfThreadOrigin, THREAD_PAGE_SIZE, type GeneralThreadPage, type RoutineRef, type ThreadOrigin, type ThreadPage } from '@rerun/contracts'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany } from '@/supabase/supabase-helpers'

const THREAD_COLUMNS = ['id', 'title', 'status', 'source', 'created_at', 'updated_at', 'origin_agent_id', 'automation_name', 'outcome', 'first_message'] as const

// The threads General hangs under its messages, newest first. Read from Supabase alone: the engine
// mirrors every conversation it opens on its own (`agent.session.created`), and the live state
// comes from the board store, so there is nothing to ask the Box for here.
export async function listAgentThreads(agentId: string, actor?: Actor, before?: string, origin?: ThreadOrigin, routine?: RoutineRef): Promise<ThreadPage> {
    const { actor: caller, agent } = await assertAgentAccess(agentId, 'use', actor)
    const owner = ownerFilterOf(agent, caller)
    if (!owner) return { threads: [], before: null }
    const { data, error } = await selectMany(createServiceRoleClient(), 'sessions', THREAD_COLUMNS, { agent_id: agent.id, kind: 'thread', ...NOT_ARCHIVED, ...owner.filter, source: origin ? sourcesOfThreadOrigin(origin) : undefined, created_at: before ? { lte: before } : undefined, ...routineFilter(routine) }, { column: 'created_at', ascending: false }, THREAD_PAGE_SIZE)
    if (error) throw error
    const rows = data ?? []
    const threads = rows.map(row => ({
        id: row.id,
        title: row.title,
        status: row.status,
        source: (row.source ?? 'dashboard') as SessionSource,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        originAgentId: row.origin_agent_id,
        automationName: row.automation_name,
        outcome: row.outcome,
        firstMessage: row.first_message,
    }))
    return { threads, before: rows.length === THREAD_PAGE_SIZE ? rows[rows.length - 1].created_at : null }
}

// The threads of General as the app reads them, a page at a time, each with the name of the
// coworker that opened it.
export async function listGeneralThreads(ctx: WorkspaceContext, agentId: string, before?: string, origin?: ThreadOrigin, routine?: RoutineRef): Promise<GeneralThreadPage> {
    const page = await listAgentThreads(agentId, actorFromContext(ctx), before, origin, routine)
    const namesById = await originNames(createServiceRoleClient(), [...new Set(page.threads.map(thread => thread.originAgentId).filter((id): id is string => !!id))])
    return { threads: page.threads.map(thread => ({ ...thread, originAgentName: thread.originAgentId ? (namesById.get(thread.originAgentId) ?? null) : null })), before: page.before }
}
