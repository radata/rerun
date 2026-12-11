'use client'

import { FOREMAN_AGENT_ID, type Conversation } from '@rerun/contracts'
import { useMemo } from 'react'

import type { SessionEntry } from '@/lib/board/types'
import { useBoardStore } from '@/stores/board.store'
import { useForemanThreadsStore, useHiddenThreadIds } from '@/stores/foreman-threads.store'

const NONE: Conversation[] = []

/**
 * What one coworker's conversations are doing right now: the board's live statuses. The Chief of Staff
 * is not on the board, so its own come from the list of its conversations, kept live by its column,
 * without the threads archived or deleted since a page read them.
 */
export function useAgentLiveSessions(agentId: string): SessionEntry[] {
    const foreman = agentId === FOREMAN_AGENT_ID
    const sessions = useBoardStore(s => s.sessions)
    const conversations = useForemanThreadsStore(state => (foreman ? state.conversations : NONE))
    const hidden = useHiddenThreadIds(foreman)
    return useMemo(
        () =>
            foreman
                ? conversations.flatMap(conversation => (conversation.id && !hidden.has(conversation.id) ? [{ id: conversation.id, agentId, originAgentId: null, status: conversation.status }] : []))
                : sessions.filter(session => session.agentId === agentId),
        [foreman, conversations, hidden, sessions, agentId]
    )
}
