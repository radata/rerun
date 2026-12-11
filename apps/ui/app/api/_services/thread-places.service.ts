import { assertAgentAccess, type Actor } from '@/app/api/_auth/access'
import { NOT_ARCHIVED, ownerFilterOf } from '@/app/api/_services/session-history.service'
import { routineFilter, sourcesOf } from '@/lib/chat/history-filter'
import { routineRefOf, type ThreadPlaces, type ThreadRoutine } from '@rerun/contracts'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import type { Database } from '@/app/api/database.types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { selectCount, selectMany, type Filters } from '@/supabase/supabase-helpers'

// PostgREST's cap on one select. A page that fills it may hide older routines: the next page leaves
// out the routines already seen, so each one brings at least one more.
export const ROUTINE_SCAN_LIMIT = 1000
// A coworker with more distinct routines than pages can bring is cut there rather than read forever.
const ROUTINE_SCAN_PAGES = 20
const ROUTINE_COLUMNS = ['automation_name', 'title', 'source', 'outcome', 'updated_at'] as const

type Listed = { agent_id: string; owner_user_id?: string; kind: 'thread'; archived_at: { isNull: true } }
// Each routine, with when its newest run was last touched.
type Routines = Map<string, { routine: ThreadRoutine; at: string }>

const keyOf = (routine: { name: string; byTitle: boolean }) => `${routine.byTitle}:${routine.name}`

export async function listAgentThreadPlaces(agentId: string, actor?: Actor): Promise<ThreadPlaces> {
    const { actor: caller, agent } = await assertAgentAccess(agentId, 'use', actor)
    const owner = ownerFilterOf(agent, caller)
    if (!owner) return { chats: 0, fromCoworkers: 0, routines: [] }
    const supabase = createServiceRoleClient()
    const listed: Listed = { agent_id: agent.id, ...owner.filter, kind: 'thread', ...NOT_ARCHIVED }
    const routines: Routines = new Map()
    const [chats, fromCoworkers, namedFull, titledFull] = await Promise.all([
        selectCount(supabase, 'sessions', { ...listed, source: sourcesOf('chats') }),
        selectCount(supabase, 'sessions', { ...listed, source: sourcesOf('coworkers') }),
        // A run names its routine; one from before that column did is named by its title.
        scanRoutines(supabase, listed, routines, 'automation_name'),
        scanRoutines(supabase, listed, routines, 'title'),
    ])
    if (chats.error) throw chats.error
    if (fromCoworkers.error) throw fromCoworkers.error

    if (namedFull || titledFull) {
        await Promise.all(
            [...routines.values()].map(async ({ routine }) => {
                const counted = await selectCount(supabase, 'sessions', { ...listed, source: sourcesOf('automations'), ...routineFilter(routine) })
                if (counted.error) throw counted.error
                routine.runs = counted.data ?? routine.runs
            }),
        )
    }
    const byNewestRun = [...routines.values()].sort((a, b) => b.at.localeCompare(a.at)).map(({ routine }) => routine)
    return { chats: chats.data ?? 0, fromCoworkers: fromCoworkers.data ?? 0, routines: byNewestRun }
}

// Reads the runs of the routines named by `column`, newest first, a page at a time, each page leaving
// out the routines already seen. True when a page was full: its routines may count more runs than read.
async function scanRoutines(supabase: SupabaseClient<Database>, listed: Listed, routines: Routines, column: 'automation_name' | 'title'): Promise<boolean> {
    const byTitle = column === 'title'
    const seen: string[] = []
    let full = false
    for (let page = 0; page < ROUTINE_SCAN_PAGES; page++) {
        // NOT IN already leaves the runs without a routine name out.
        const named: Filters<'sessions'> = byTitle ? { automation_name: { isNull: true }, title: seen.length > 0 ? { notIn: seen } : undefined } : { automation_name: seen.length > 0 ? { notIn: seen } : { notNull: true } }
        const { data, error } = await selectMany(supabase, 'sessions', ROUTINE_COLUMNS, { ...listed, source: sourcesOf('automations'), ...named }, { column: 'updated_at', ascending: false }, ROUTINE_SCAN_LIMIT)
        if (error) throw error
        const runs = data ?? []
        for (const run of runs) {
            const ref = routineRefOf({ title: run.title, automationName: run.automation_name })
            const known = routines.get(keyOf(ref))
            if (known) {
                known.routine.runs++
                continue
            }
            routines.set(keyOf(ref), { routine: { ...ref, source: run.source === 'trigger' ? 'trigger' : 'schedule', runs: 1, lastFailed: run.outcome === 'failed' }, at: run.updated_at })
            seen.push(ref.name)
        }
        if (runs.length < ROUTINE_SCAN_LIMIT) return full
        full = true
    }
    return full
}
