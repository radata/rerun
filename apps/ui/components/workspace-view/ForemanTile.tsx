'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useRef, useState } from 'react'

import { useMachineAway } from '@/components/machine/useMachineTransition'
import { Orb } from '@/components/foreman/Orb'
import { useForemanAsAgent } from '@/components/foreman/ForemanCard'
import type { CoworkerMenuActions } from '@/components/agent/CoworkerMenuItems'
import { CoworkerTile } from '@/components/workspace-view/CoworkerTile'
import { useForemanInCenter } from '@/components/workspace-view/useForemanInCenter'
import { useCountedUnseenRuns } from '@/hooks/useUnseenGroups'
import { fetchLiveSessions } from '@/lib/board/live-sessions'
import { computeAgentStatus, type AgentStatus } from '@/lib/board/types'
import { showForemanConversation } from '@/lib/notifications/open-inbox-item'
import { unseenCountsByAgent } from '@/lib/notifications/unseen-runs'
import { useCoworkerPreviewsStore } from '@/stores/coworker-previews.store'
import { foremanOrbState, useForemanStore } from '@/stores/foreman.store'
import { useForemanVisible } from '@/components/foreman/useForemanVisible'
import { useSimpleDetailsStore } from '@/stores/simple-details.store'
import { createClient } from '@/supabase/client'
import { useSession } from '@/supabase/session/SessionProvider'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { useRealtimeSubscription } from '@/supabase/useRealtimeSubscription'

// Its row in the database, which the line under it is read by: the app calls it by its name.
function useForemanRowId(): string | null {
    const workspaceId = useSession().workspace?.id
    const [rowId, setRowId] = useState<string | null>(null)
    useEffect(() => {
        if (!workspaceId) return
        let alive = true
        void selectMaybeSingle(createClient(), 'agents', ['id'] as const, { workspace_id: workspaceId, kind: 'foreman' }).then(({ data }) => {
            if (alive) setRowId(data?.id ?? null)
        })
        return () => {
            alive = false
        }
    }, [workspaceId])
    return rowId
}

// Where its own threads stand: waiting on the person, or stopped on an error. Its sessions are not on the
// board, which only follows the coworkers of a Box, so they are read again whenever one of them changes:
// the hub writes their status, wherever the run or the answer came from.
export function useForemanThreadsStatus(rowId: string | null): AgentStatus {
    const [status, setStatus] = useState<AgentStatus>('idle')
    const [reads, setReads] = useState(0)
    const liveIds = useRef<ReadonlySet<string>>(new Set())
    const readAgain = () => setReads(n => n + 1)
    useRealtimeSubscription('sessions', {
        channelId: `foreman-tile-status-${rowId ?? 'none'}`,
        filter: rowId ? { column: 'agent_id', value: rowId } : undefined,
        enabled: !!rowId,
        onInsert: readAgain,
        onUpdate: readAgain,
        // A DELETE reaches every tab of every workspace, unfiltered and carrying only its id (RER-796).
        // An idle session is not in hand, and its going changes nothing shown.
        onDelete: row => {
            if (liveIds.current.has(row.id)) readAgain()
        },
        onResync: readAgain,
    })
    useEffect(() => {
        if (!rowId) return
        let alive = true
        void fetchLiveSessions(createClient(), [rowId]).then(sessions => {
            if (!alive || !sessions) return
            liveIds.current = new Set(sessions.map(session => session.id))
            setStatus(computeAgentStatus(sessions, true))
        })
        return () => {
            alive = false
        }
    }, [rowId, reads])
    return status
}

const ACTIONS: CoworkerMenuActions = {
    onNewConversation: () => {
        const store = useForemanStore.getState()
        store.openInCenter()
        store.newChat()
    },
    onOpenCard: () => {
        useForemanStore.getState().openInCenter()
        useSimpleDetailsStore.getState().setWanted(true)
    },
}

/** The Chief of Staff at the top of the list, in place of the orb that floats over the board: a coworker's tile, with its orb. */
export function ForemanTile({ paused = false }: { paused?: boolean }) {
    return useForemanVisible() ? <VisibleForemanTile paused={paused} /> : null
}

// Mounted only where the Chief of Staff shows, so a workspace without one reads none of its rows.
function VisibleForemanTile({ paused }: { paused: boolean }) {
    const tView = useTranslations('workspaceView.foreman')
    const base = useForemanAsAgent()
    const open = useForemanInCenter()
    const activity = useForemanStore(s => s.activity)
    const viewerId = useSession().user?.id ?? null
    const rowId = useForemanRowId()
    const preview = useCoworkerPreviewsStore(s => (rowId ? s.byAgent[rowId] : undefined))
    const unseenRuns = useCountedUnseenRuns(rowId)
    const unseenCount = rowId ? (unseenCountsByAgent(unseenRuns).get(rowId) ?? 0) : 0
    const newestUnseen = rowId ? unseenRuns.find(run => run.agent_id === rowId) : undefined
    const threads = useForemanThreadsStatus(rowId)
    const machine = useMachineAway()
    const status: AgentStatus = activity !== 'idle' ? 'working' : threads
    // Its line until it has said something: what it is for.
    const agent = useMemo(() => ({ ...base, description: tView('line'), status }), [base, tView, status])

    return (
        <CoworkerTile
            agent={agent}
            preview={preview}
            viewerId={viewerId}
            selected={open}
            unseen={unseenCount > 0}
            unseenCount={unseenCount}
            onOpen={() => {
                const foreman = useForemanStore.getState()
                foreman.openInCenter()
                if (newestUnseen) void showForemanConversation(newestUnseen.session_id)
            }}
            actions={ACTIONS}
            machine={machine}
            avatar={size => <Orb size={size - 6} state={foremanOrbState({ open, activity })} paused={paused} facing="right" />}
        />
    )
}
