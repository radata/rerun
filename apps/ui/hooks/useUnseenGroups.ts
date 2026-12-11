'use client'

import { useMemo } from 'react'

import { useNotificationPrefs } from '@/hooks/useNotificationPrefs'
import { isScheduledSource } from '@/lib/notifications/prefs'
import { inboxShowsFinishedRuns } from '@/lib/notifications/routing'
import { countedUnseenRuns, groupUnseenRuns, unseenGroupLabel, type UnseenGroup, type UnseenRun } from '@/lib/notifications/unseen-runs'
import { useBoardStore } from '@/stores/board.store'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'

export type LabeledUnseenGroup = UnseenGroup & { label: string; scheduled: boolean }

function useLabeledGroups(runs: UnseenRun[]): LabeledUnseenGroup[] {
    const schedules = useBoardStore(state => state.agentSchedules)
    return useMemo(() => {
        const names = new Map(schedules.map(s => [`${s.agentId}:${s.slug}`, s.name]))
        return groupUnseenRuns(runs).map(group => ({ ...group, label: unseenGroupLabel(group, names), scheduled: isScheduledSource(group.source) && !!group.slug }))
    }, [runs, schedules])
}

// The unseen runs as the inbox and the board show them: a scheduled task under its name rather than
// the `schedule: <slug>` title its sessions carry.
export function useUnseenGroups(): LabeledUnseenGroup[] {
    return useLabeledGroups(useUnseenRunsStore(state => state.runs))
}

// The unseen runs a coworker's tile counts: none of one whose finished runs the reader keeps quiet
// (« Only when I am needed »). `foremanRowId` is the Chief of Staff's row, read under its own rule.
export function useCountedUnseenRuns(foremanRowId: string | null = null): UnseenRun[] {
    const runs = useUnseenRunsStore(state => state.runs)
    const { prefs } = useNotificationPrefs()
    return useMemo(() => countedUnseenRuns(runs, prefs, foremanRowId), [runs, prefs, foremanRowId])
}

// The conversations a list marks as not opened yet: the ones its coworker's tile counts. None when the
// reader keeps that coworker's finished runs quiet. `ruleAgentId` is `FOREMAN_AGENT_ID` for the Chief of
// Staff, as its settings are keyed.
export function useCountedUnseenSessionIds(ruleAgentId: string): ReadonlySet<string> {
    const runs = useUnseenRunsStore(state => state.runs)
    const { prefs } = useNotificationPrefs()
    const counted = inboxShowsFinishedRuns(prefs, ruleAgentId)
    return useMemo(() => new Set(counted ? runs.map(run => run.session_id) : []), [runs, counted])
}

// The board's results on each coworker, under the same rule as the tiles.
export function useCountedUnseenGroups(): LabeledUnseenGroup[] {
    return useLabeledGroups(useCountedUnseenRuns())
}
