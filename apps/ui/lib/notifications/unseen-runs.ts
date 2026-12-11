import { FOREMAN_AGENT_ID } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'

import { isScheduledSource } from './prefs'
import { inboxShowsFinishedRuns } from './routing'

export type UnseenRun = Database['public']['Functions']['unseen_runs']['Returns'][number]

// One line of the inbox and of the board card. Every run of the same scheduled task is folded into
// one line: an hourly task left alone for a day is « ×24 », not twenty-four lines.
export type UnseenGroup = {
    key: string
    agentId: string
    source: UnseenRun['source']
    slug: string | null
    automationName: string | null
    title: string
    message: string
    sessionIds: string[]
    latestSessionId: string
    count: number
    at: number
}

export function groupKeyOf(run: Pick<UnseenRun, 'session_id' | 'agent_id' | 'source' | 'slug'>): string {
    return isScheduledSource(run.source) && run.slug ? `${run.agent_id}:${run.source}:${run.slug}` : run.session_id
}

// Newest first, like the rows the function returns.
export function groupUnseenRuns(runs: UnseenRun[]): UnseenGroup[] {
    const groups = new Map<string, UnseenGroup>()
    for (const run of runs) {
        const key = groupKeyOf(run)
        const at = new Date(run.last_at).getTime()
        const group = groups.get(key)
        if (!group) {
            groups.set(key, { key, agentId: run.agent_id, source: run.source, slug: run.slug, automationName: run.automation_name ?? null, title: run.title, message: run.message, sessionIds: [run.session_id], latestSessionId: run.session_id, count: run.run_count, at })
            continue
        }
        group.sessionIds.push(run.session_id)
        group.count += run.run_count
        if (at > group.at) Object.assign(group, { at, title: run.title, message: run.message, latestSessionId: run.session_id, automationName: run.automation_name ?? group.automationName })
    }
    return [...groups.values()].sort((a, b) => b.at - a.at)
}

// A scheduled task under its current name, or the one its session kept once the task is gone (a
// one-off deletes itself after its run), then its slug. `scheduleNames` is keyed `agentId:slug`.
export function unseenGroupLabel(group: UnseenGroup, scheduleNames: Map<string, string>): string {
    if (!isScheduledSource(group.source) || !group.slug) return group.title
    if (group.source !== 'schedule') return group.slug
    return scheduleNames.get(`${group.agentId}:${group.slug}`) || group.automationName || group.slug
}

export const unseenCount = (runs: UnseenRun[]) => runs.reduce((sum, run) => sum + run.run_count, 0)

// How many conversations of each coworker hold a run nobody opened yet, keyed by its id: the number on
// its tile, as many as the threads its list marks.
export function unseenCountsByAgent(runs: readonly UnseenRun[]): Map<string, number> {
    const counts = new Map<string, number>()
    for (const run of runs) counts.set(run.agent_id, (counts.get(run.agent_id) ?? 0) + 1)
    return counts
}

// The unseen runs a tile may count: none of a coworker whose finished runs the reader's settings keep
// quiet, the rule the inbox follows. The Chief of Staff's row answers to the rule kept under `FOREMAN_AGENT_ID`.
export function countedUnseenRuns(runs: readonly UnseenRun[], prefs: unknown, foremanRowId: string | null): UnseenRun[] {
    return runs.filter(run => inboxShowsFinishedRuns(prefs, run.agent_id === foremanRowId ? FOREMAN_AGENT_ID : run.agent_id))
}

// A row the user marked seen in this tab stays hidden even if a fetch that started before the write
// brings it back. Only a run that finished after that moment shows it again.
export function withoutSeenLocally(runs: UnseenRun[], seenLocally: Record<string, number>): UnseenRun[] {
    return runs.filter(run => {
        const seenAt = seenLocally[run.session_id]
        return seenAt === undefined || new Date(run.last_at).getTime() > seenAt
    })
}
