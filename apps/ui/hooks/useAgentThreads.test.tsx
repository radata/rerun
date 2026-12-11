// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ThreadRow } from '@rerun/contracts'

// A server action whose request never reaches the server (a laptop waking up before its network,
// one going back to sleep mid-request) rejects with the browser's own TypeError. The threads are
// read again on every realtime event and every resync of the channel, with nobody waiting on the
// answer: such a rejection used to surface as an unhandled "Failed to fetch" (RER-94).

const mocks = vi.hoisted(() => ({ listAgentThreadsAction: vi.fn() }))
vi.mock('@/app/api/_actions/session.actions', () => ({ listAgentThreadsAction: mocks.listAgentThreadsAction }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: { sessions: [] }) => unknown) => select({ sessions: [] }) }))

const REFRESH_DEBOUNCE_MS = 500

const thread: ThreadRow = {
    id: 'session-1',
    title: 'Weekly report',
    status: 'idle',
    source: 'dashboard',
    createdAt: '2026-11-12T09:00:00.000Z',
    updatedAt: '2026-11-12T09:05:00.000Z',
    originAgentId: null,
    automationName: null,
    outcome: null,
    firstMessage: 'Write the weekly report',
}

let root: Root | null = null
let seen = {} as import('./useAgentThreads').ThreadFeed & { refresh: () => void }
let unhandled: unknown[] = []
const collectUnhandled = (reason: unknown) => unhandled.push(reason)

async function mount() {
    const { useAgentThreads } = await import('./useAgentThreads')
    function Probe() {
        const { feed, refresh } = useAgentThreads('agent-1')
        seen = { ...feed, refresh }
        return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Probe)))
}

async function settleRejections() {
    vi.useRealTimers()
    await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
    })
}

describe('useAgentThreads on a network failure', () => {
    beforeEach(() => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        mocks.listAgentThreadsAction.mockReset()
        unhandled = []
        process.on('unhandledRejection', collectUnhandled)
    })
    afterEach(() => {
        process.off('unhandledRejection', collectUnhandled)
        act(() => root?.unmount())
        root = null
        vi.useRealTimers()
    })

    it('keeps the threads it shows when a refresh never reaches the server', async () => {
        vi.useFakeTimers()
        mocks.listAgentThreadsAction.mockResolvedValueOnce({ threads: [thread], before: null }).mockRejectedValueOnce(new TypeError('Failed to fetch'))
        await mount()
        expect(seen.threads.map(row => row.id)).toEqual(['session-1'])

        await act(async () => {
            seen.refresh()
            await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS)
        })
        await settleRejections()

        expect(mocks.listAgentThreadsAction).toHaveBeenCalledTimes(2)
        expect(unhandled).toEqual([])
        expect(seen.threads.map(row => row.id)).toEqual(['session-1'])
    })

    it('leaves nothing behind when the first read never reaches the server', async () => {
        mocks.listAgentThreadsAction.mockRejectedValueOnce(new TypeError('Failed to fetch'))
        await mount()
        await settleRejections()

        expect(mocks.listAgentThreadsAction).toHaveBeenCalledTimes(1)
        expect(unhandled).toEqual([])
        expect(seen.threads).toEqual([])
    })
})

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 12, 12, 0, 0) - minutes * 60_000).toISOString()
const row = (id: string, minutes: number): ThreadRow => ({ ...thread, id, createdAt: at(minutes) })

describe('useAgentThreads, a page at a time', () => {
    beforeEach(() => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        mocks.listAgentThreadsAction.mockReset()
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        vi.useRealTimers()
    })

    it('reads the page before the oldest thread it holds, below them, until nothing older is left', async () => {
        mocks.listAgentThreadsAction.mockResolvedValueOnce({ threads: [row('t1', 1), row('t2', 2)], before: at(2) }).mockResolvedValueOnce({ threads: [row('t2', 2), row('t3', 3)], before: null })
        await mount()
        expect(seen.olderLeft).toBe(true)

        await act(async () => seen.loadOlder())

        expect(mocks.listAgentThreadsAction).toHaveBeenLastCalledWith('agent-1', at(2))
        expect(seen.threads.map(t => t.id)).toEqual(['t1', 't2', 't3'])
        expect(seen.olderLeft).toBe(false)
    })

    it('reads only the newest page again on a realtime event, the older pages kept below it', async () => {
        vi.useFakeTimers()
        mocks.listAgentThreadsAction
            .mockResolvedValueOnce({ threads: [row('t1', 1), row('t2', 2)], before: at(2) })
            .mockResolvedValueOnce({ threads: [row('t3', 3)], before: at(3) })
            .mockResolvedValueOnce({ threads: [row('t0', 0), row('t1', 1)], before: at(1) })
        await mount()
        await act(async () => seen.loadOlder())

        await act(async () => {
            seen.refresh()
            await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS)
        })

        expect(mocks.listAgentThreadsAction).toHaveBeenLastCalledWith('agent-1')
        expect(seen.threads.map(t => t.id)).toEqual(['t0', 't1', 't2', 't3'])
        expect(seen.olderLeft).toBe(true)
    })

    it('marks a page asked by scrolling as failed, and keeps what it holds', async () => {
        mocks.listAgentThreadsAction.mockResolvedValueOnce({ threads: [row('t1', 1)], before: at(1) }).mockResolvedValueOnce(null)
        await mount()

        await act(async () => seen.loadOlder())

        expect(seen.olderFailed).toBe(true)
        expect(seen.threads.map(t => t.id)).toEqual(['t1'])
    })
})
