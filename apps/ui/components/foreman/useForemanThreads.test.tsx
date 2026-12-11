// @vitest-environment happy-dom
import { THREAD_PAGE_SIZE, type Conversation } from '@rerun/contracts'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listForemanConversationsAction } from '@/app/api/_actions/foreman-conversation.actions'
import { listArchivedAgentSessionsAction } from '@/app/api/_actions/session.actions'
import type { SessionHistoryEntry } from '@rerun/contracts'
import { useForemanThreadsStore } from '@/stores/foreman-threads.store'
import { useRealtimeSubscription } from '@/supabase/useRealtimeSubscription'

import { useForemanThreads, useForemanThreadsSync, type ForemanThreads } from './useForemanThreads'

const account = vi.hoisted(() => ({ userId: 'ada' }))
vi.mock('@/supabase/useRealtimeSubscription', () => ({ useRealtimeSubscription: vi.fn() }))
vi.mock('@/supabase/session/SessionProvider', () => ({ useSession: () => ({ user: { id: account.userId }, workspace: { id: 7 } }) }))
vi.mock('@/app/api/_actions/foreman-conversation.actions', () => ({ listForemanConversationsAction: vi.fn() }))
vi.mock('@/app/api/_actions/session.actions', () => ({ listArchivedAgentSessionsAction: vi.fn(), listAgentThreadsAction: vi.fn(async () => null) }))
vi.mock('@/hooks/useAgentThreads', () => ({ useAgentThreads: () => ({ feed: { threads: [], olderLeft: false, loadingOlder: false, olderFailed: false, loadOlder: async () => {}, retryOlder: () => {} }, refresh: () => {}, patch: () => {} }) }))

function conversation(id: string, extra: Partial<Conversation> = {}): Conversation {
    return { id, agentId: 'foreman', engineSessionId: `engine-${id}`, title: id, status: 'idle', source: 'web', updatedAt: '2026-12-06T09:00:00Z', originAgentName: null, kind: 'thread', ...extra } as Conversation
}

const SHOWN = [conversation('general', { kind: 'general' }), conversation('thread-open')]
const ARCHIVED = { entries: [{ id: 'thread-archived', engineSessionId: 'engine-thread-archived', kind: 'thread', archivedAt: '2026-12-05T09:00:00Z' } as SessionHistoryEntry], total: 1 }
const STORE = useForemanThreadsStore.getState()

let root: Root | null = null
const seen: Record<string, ForemanThreads> = {}

// The tab as it is mounted: the sync once, and as many places showing the list as asked.
async function mount(places: Record<string, boolean>) {
    function Place({ name, enabled }: { name: string; enabled: boolean }) {
        seen[name] = useForemanThreads(enabled)
        return null
    }
    function Tab() {
        useForemanThreadsSync()
        return Object.entries(places).map(([name, enabled]) => createElement(Place, { key: name, name, enabled }))
    }
    root ??= createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Tab)))
}

const subscription = () => vi.mocked(useRealtimeSubscription).mock.calls.at(-1)?.[1] as { enabled: boolean; onDelete?: (row: { id: string }) => void; onUpdate?: () => void }

function deleted(id: string) {
    act(() => subscription().onDelete?.({ id }))
    act(() => vi.advanceTimersByTime(600))
}

beforeEach(() => {
    vi.useFakeTimers()
    account.userId = 'ada'
    useForemanThreadsStore.setState(STORE, true)
    vi.mocked(useRealtimeSubscription).mockClear()
    vi.mocked(listForemanConversationsAction).mockReset().mockResolvedValue(SHOWN)
    vi.mocked(listArchivedAgentSessionsAction).mockReset().mockResolvedValue(ARCHIVED)
})
afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.useRealTimers()
})

describe("the Chief of Staff's list, shown in several places of a tab", () => {
    it('is read once and followed by one channel, whatever the number of places', async () => {
        await mount({ column: true, inbox: true })
        expect(listForemanConversationsAction).toHaveBeenCalledTimes(1)
        expect(subscription().enabled).toBe(true)
        expect(seen.column.threads.map(thread => thread.id)).toEqual(['thread-open'])
        expect(seen.inbox.sessionIds).toEqual(new Set(['general', 'thread-open', 'thread-archived']))
    })

    it('is neither read nor followed while nothing shows it', async () => {
        await mount({ column: false })
        expect(listForemanConversationsAction).not.toHaveBeenCalled()
        expect(subscription().enabled).toBe(false)
    })

    it('stays empty for a place that does not need it, even when another one has it', async () => {
        await mount({ column: false, inbox: true })
        expect(seen.inbox.threads).toHaveLength(1)
        expect(seen.column.threads).toEqual([])
        expect(seen.column.sessionIds.size).toBe(0)
    })

    it('reads once for a change, however many places show it', async () => {
        await mount({ column: true, inbox: true })
        act(() => subscription().onUpdate?.())
        act(() => vi.advanceTimersByTime(600))
        expect(listForemanConversationsAction).toHaveBeenCalledTimes(2)
    })

    it('starts from an empty list for another account', async () => {
        await mount({ inbox: true })
        account.userId = 'grace'
        vi.mocked(listForemanConversationsAction).mockReturnValue(new Promise(() => {}))
        await mount({ inbox: true })
        expect(seen.inbox.sessionIds.size).toBe(0)
    })
})

// RER-796: Realtime sends every DELETE of `sessions`, in every workspace, to every tab, with only the
// row's id. A tab reads its list again only for a conversation it shows.
describe("a deleted session and the Chief of Staff's list", () => {
    it('does not read the list again for a conversation it does not show', async () => {
        await mount({ inbox: true })
        expect(listForemanConversationsAction).toHaveBeenCalledTimes(1)
        deleted('a-session-of-another-workspace')
        expect(listForemanConversationsAction).toHaveBeenCalledTimes(1)
    })

    it('reads the list again when one of its threads goes, and no longer shows it', async () => {
        await mount({ inbox: true })
        deleted('thread-open')
        expect(listForemanConversationsAction).toHaveBeenCalledTimes(2)
        // A page read before the deletion may still hold it.
        expect(seen.inbox.threads).toEqual([])
    })

    it('reads the list again when one of its archived threads goes', async () => {
        await mount({ inbox: true })
        deleted('thread-archived')
        expect(listForemanConversationsAction).toHaveBeenCalledTimes(2)
    })
})

describe("the Chief of Staff's list, its newest page", () => {
    const minute = (m: number) => new Date(Date.UTC(2026, 11, 6, 9, m)).toISOString()
    const page = (from: number, count: number) => Array.from({ length: count }, (_, i) => conversation(`t${from + i}`, { updatedAt: minute(59 - from - i) }))

    it('reads the thread on screen with the newest page, and keeps it when the page is read again', async () => {
        await mount({ column: true })
        const first = page(0, THREAD_PAGE_SIZE)
        const onScreen = conversation('far-back', { updatedAt: minute(1) })
        vi.mocked(listForemanConversationsAction).mockResolvedValueOnce([...first, onScreen])
        act(() => useForemanThreadsStore.getState().show('far-back'))
        await act(async () => vi.advanceTimersByTime(600))

        expect(listForemanConversationsAction).toHaveBeenLastCalledWith(undefined, 'far-back')
        expect(seen.column.threads.map(thread => thread.id)).toContain('far-back')

        vi.mocked(listForemanConversationsAction).mockResolvedValueOnce(first)
        act(() => subscription().onUpdate?.())
        await act(async () => vi.advanceTimersByTime(600))
        expect(seen.column.threads.map(thread => thread.id)).toContain('far-back')
    })

    it('hides a thread of an older page once it is archived', async () => {
        vi.mocked(listForemanConversationsAction).mockResolvedValueOnce([...SHOWN, conversation('thread-archived', { updatedAt: '2026-12-01T09:00:00Z' })])
        await mount({ column: true })
        expect(seen.column.threads.map(thread => thread.id)).toEqual(['thread-open'])
        expect(seen.column.archived.map(entry => entry.id)).toEqual(['thread-archived'])
    })
})
