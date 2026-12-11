import { FOREMAN_AGENT_ID, THREAD_PAGE_SIZE, type Conversation } from '@rerun/contracts'
import { useMemo } from 'react'
import { create } from 'zustand'

import { listForemanConversationsAction } from '@/app/api/_actions/foreman-conversation.actions'
import { listArchivedAgentSessionsAction } from '@/app/api/_actions/session.actions'
import type { SessionHistoryEntry } from '@rerun/contracts'

// A run that ends writes its status, then its title: one read covers both.
const REFRESH_DEBOUNCE_MS = 500

type ForemanThreadsState = {
    // Whose list this is: another account or workspace starts from an empty one.
    owner: string | null
    // General and the threads in use, the latest updated first: the newest page, and the threads read
    // with an earlier one that are older than it (the one on screen).
    conversations: Conversation[]
    archived: SessionHistoryEntry[]
    // Deleted since they were read: a page read before the deletion may still hold them.
    gone: ReadonlySet<string>
    // The thread on screen, read with every newest page however far back it sits.
    onScreen: string | null
    // Counts the reads of the newest page: what follows the same conversations (General's branches)
    // reads again when it moves.
    revision: number
    // The parts of the screen that show the list right now. It is read and followed while there is
    // one, once for all of them.
    watchers: number
    watch: () => () => void
    open: (owner: string) => void
    show: (sessionId: string | null) => void
    forget: (sessionId: string) => void
    load: () => Promise<void>
    refresh: () => void
    holds: (sessionId: string) => boolean
}

export type Thread = Conversation & { id: string }

export const isThread = (conversation: Conversation): conversation is Thread => conversation.kind === 'thread' && !!conversation.id

// The `updatedAt` of the oldest thread of a full page; null when the page was not full, so nothing is
// older. The page also brings older threads (the one on screen, those waiting on the person): the edge
// is the last of the page itself.
function pageEdgeOf(rows: readonly Conversation[]): string | null {
    const threads = rows.filter(isThread)
    if (threads.length < THREAD_PAGE_SIZE) return null
    return threads.map(thread => thread.updatedAt).sort((a, b) => Date.parse(b) - Date.parse(a))[THREAD_PAGE_SIZE - 1]
}

// The newest page read again, over what the list holds: the page stands for its own stretch of time,
// the older threads read with an earlier one stay below it.
function withNewestConversations(held: readonly Conversation[], page: readonly Conversation[]): Conversation[] {
    const edge = pageEdgeOf(page)
    if (!edge) return [...page]
    const fresh = new Set(page.map(conversation => conversation.id))
    return [...page, ...held.filter(conversation => isThread(conversation) && !fresh.has(conversation.id) && Date.parse(conversation.updatedAt) < Date.parse(edge))]
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null

const EMPTY_LIST = { conversations: [], archived: [], gone: new Set<string>(), revision: 0 }

export const useForemanThreadsStore = create<ForemanThreadsState>()((set, get) => ({
    owner: null,
    onScreen: null,
    ...EMPTY_LIST,
    watchers: 0,
    watch: () => {
        set(state => ({ watchers: state.watchers + 1 }))
        let released = false
        return () => {
            if (released) return
            released = true
            set(state => ({ watchers: state.watchers - 1 }))
        }
    },
    open: owner => {
        if (get().owner !== owner) set({ owner, ...EMPTY_LIST })
        void get().load()
    },
    show: sessionId => {
        if (get().onScreen === sessionId) return
        set({ onScreen: sessionId })
        if (sessionId && get().watchers > 0 && !get().holds(sessionId)) get().refresh()
    },
    // A DELETE reaches every tab unfiltered: the list is read again only when it holds the id. The id
    // is kept either way, for a branch of General read further back than the list.
    forget: sessionId => {
        const held = get().holds(sessionId)
        set(state => ({ gone: new Set(state.gone).add(sessionId) }))
        if (held) get().refresh()
    },
    // A read the network drops is taken again at the next realtime event or resync; the rows in
    // hand stay until then.
    load: async () => {
        const { owner, onScreen } = get()
        const [rows, archived] = await Promise.all([listForemanConversationsAction(undefined, onScreen ?? undefined).catch(() => null), listArchivedAgentSessionsAction(FOREMAN_AGENT_ID).catch(() => null)])
        if (get().owner !== owner) return
        if (rows) set(state => ({ conversations: withNewestConversations(state.conversations, rows), revision: state.revision + 1 }))
        if (archived) set({ archived: archived.entries })
    },
    refresh: () => {
        if (refreshTimer) clearTimeout(refreshTimer)
        refreshTimer = setTimeout(() => {
            refreshTimer = null
            void get().load()
        }, REFRESH_DEBOUNCE_MS)
    },
    holds: sessionId => get().conversations.some(conversation => conversation.id === sessionId) || get().archived.some(entry => entry.id === sessionId),
}))

const NO_ENTRIES: SessionHistoryEntry[] = []

// The threads a page read earlier may still hold that are gone since: archived (the archived list is
// read with every newest page) or deleted. Hidden where they are shown rather than dropped, so a
// thread restored comes back.
export function useHiddenThreadIds(enabled: boolean): ReadonlySet<string> {
    const archived = useForemanThreadsStore(state => (enabled ? state.archived : NO_ENTRIES))
    const gone = useForemanThreadsStore(state => state.gone)
    return useMemo(() => new Set([...gone, ...archived.flatMap(entry => entry.id ?? [])]), [archived, gone])
}
