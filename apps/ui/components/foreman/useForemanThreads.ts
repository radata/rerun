'use client'

import { FOREMAN_AGENT_ID, type Conversation, type SessionHistoryEntry, type SessionStatus, type ThreadRow, type TimedMessage } from '@rerun/contracts'
import { useEffect, useMemo, useRef } from 'react'

import { useAgentThreads } from '@/hooks/useAgentThreads'
import { useGeneralWindow } from '@/hooks/useGeneralWindow'
import { isThread, useForemanThreadsStore, useHiddenThreadIds, type Thread } from '@/stores/foreman-threads.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { useRealtimeSubscription } from '@/supabase/useRealtimeSubscription'

// A thread drawn with the parts of a coworker's: nobody else opens a conversation of the foreman, and
// none of them is a routine's run.
function threadRowOf(conversation: Thread): ThreadRow {
    return {
        id: conversation.id,
        title: conversation.title,
        status: conversation.status,
        source: conversation.source,
        createdAt: conversation.createdAt ?? conversation.updatedAt,
        updatedAt: conversation.updatedAt,
        originAgentId: null,
        automationName: null,
        outcome: null,
        firstMessage: conversation.firstMessage ?? null,
    }
}

// The same row as a coworker's list of conversations draws.
function historyEntryOf(conversation: Thread): SessionHistoryEntry {
    return { ...threadRowOf(conversation), agentId: conversation.agentId, engineSessionId: conversation.engineSessionId, originAgentName: null, kind: 'thread', archivedAt: conversation.archivedAt ?? null }
}

// `general`: this person's General once they spoke in it, null before.
export type ForemanThreads = { threads: ThreadRow[]; entries: SessionHistoryEntry[]; archived: SessionHistoryEntry[]; sessionIds: ReadonlySet<string>; general: { id: string; status: SessionStatus } | null; refresh: () => void }

const NONE: Conversation[] = []
const NO_ENTRIES: SessionHistoryEntry[] = []

/**
 * General's threads, the latest updated first, the newest page: as rows (`threads`) and as rows of the
 * list of every conversation (`entries`, the archived ones apart in `archived`), with the ids of all
 * its conversations, General included (`sessionIds`). Every part of the screen that shows them reads
 * the same list, which `useForemanThreadsSync` keeps: empty while this one does not need it. Only the
 * engine's foreman has threads.
 */
export function useForemanThreads(enabled: boolean): ForemanThreads {
    const conversations = useForemanThreadsStore(state => (enabled ? state.conversations : NONE))
    const archived = useForemanThreadsStore(state => (enabled ? state.archived : NO_ENTRIES))
    const refresh = useForemanThreadsStore(state => state.refresh)
    const hidden = useHiddenThreadIds(enabled)

    useEffect(() => (enabled ? useForemanThreadsStore.getState().watch() : undefined), [enabled])

    return useMemo(() => {
        const threads = conversations.filter(isThread).filter(thread => !thread.archivedAt && !hidden.has(thread.id))
        const general = conversations.find(conversation => conversation.kind === 'general' && conversation.id)
        return {
            threads: threads.map(threadRowOf),
            entries: threads.map(historyEntryOf),
            archived,
            sessionIds: new Set([...conversations.flatMap(conversation => (conversation.id && !hidden.has(conversation.id) ? [conversation.id] : [])), ...archived.flatMap(entry => entry.id ?? [])]),
            general: general?.id ? { id: general.id, status: general.status } : null,
            refresh,
        }
    }, [conversations, archived, refresh, hidden])
}

// The thread on screen comes with the list however far back it sits: its crumb and its tab name it.
export function useForemanThreadOnScreen(sessionId: string | null) {
    useEffect(() => {
        useForemanThreadsStore.getState().show(sessionId)
    }, [sessionId])
}

type MessageFeed = Parameters<typeof useGeneralWindow>[0]['messageFeed']

/**
 * General's window: its turns and its threads read a page at a time each, as a coworker's General
 * reads them, the threads by the time they were opened and read again each time the list is, on the
 * same realtime channel. In a thread (`onGeneral` false), only its turns.
 */
export function useForemanGeneralWindow(messages: readonly TimedMessage[], messageFeed: MessageFeed, { enabled, onGeneral }: { enabled: boolean; onGeneral: boolean }) {
    const { feed, refresh } = useAgentThreads(FOREMAN_AGENT_ID, enabled)
    const revision = useForemanThreadsStore(state => state.revision)
    const seen = useRef(revision)
    useEffect(() => {
        if (revision === seen.current) return
        // The list's first read comes with this one's own: only the next ones say something moved.
        const first = seen.current === 0
        seen.current = revision
        if (!first) refresh()
    }, [revision, refresh])
    const hidden = useHiddenThreadIds(enabled)
    const threadFeed = useMemo(() => (enabled && onGeneral ? { ...feed, threads: feed.threads.filter(thread => !hidden.has(thread.id)) } : undefined), [enabled, onGeneral, feed, hidden])
    const { edge, windowStart } = useGeneralWindow({ messages, messageFeed, threadFeed })
    return { threads: threadFeed?.threads, edge, windowStart }
}

/**
 * Reads the list while a part of the screen shows it, then again, debounced, on every change of this
 * person's conversations: a thread that opens, starts working, waits on an answer, gets its title or
 * goes. Mounted once per tab: one channel and one read, however many places show the list.
 */
export function useForemanThreadsSync() {
    const { user, workspace } = useSession()
    const watched = useForemanThreadsStore(state => state.watchers > 0)
    const owner = user?.id && workspace?.id ? `${workspace.id}:${user.id}` : null
    const enabled = watched && owner !== null
    const refresh = useForemanThreadsStore(state => state.refresh)

    useEffect(() => {
        if (enabled && owner) useForemanThreadsStore.getState().open(owner)
    }, [enabled, owner])

    useRealtimeSubscription('sessions', {
        channelId: `foreman-conversations-${user?.id ?? 'none'}`,
        enabled,
        filter: { column: 'owner_user_id', value: user?.id ?? '' },
        onInsert: refresh,
        onUpdate: refresh,
        // A DELETE reaches every tab of every workspace, unfiltered and carrying only its id (RER-796).
        onDelete: row => useForemanThreadsStore.getState().forget(row.id),
        onResync: refresh,
    })
}
