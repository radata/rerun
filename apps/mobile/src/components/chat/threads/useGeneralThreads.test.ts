import { THREAD_PAGE_SIZE, type Conversation, type GeneralThreadPage, type SessionSource } from '@rerun/contracts'
import { act, renderHook, waitFor } from '@testing-library/react-native'

import { fetchGeneralThreads } from '@/api/chat'

import type { ThreadFilter } from './general-threads'
import { useGeneralThreads } from './useGeneralThreads'

jest.mock('@/api/chat', () => ({ fetchGeneralThreads: jest.fn() }))

const fetchPage = jest.mocked(fetchGeneralThreads)
const CALLER = { accessToken: 'token', workspaceId: 1 }

// The `minute`th thread of the day: a later minute is a newer thread.
const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 8, minute)).toISOString()

const conversation = (id: string, minute: number, source: SessionSource): Conversation => ({ id, agentId: 'a', engineSessionId: `engine-${id}`, title: id, status: 'idle', source, updatedAt: at(minute), originAgentName: null, kind: 'thread', createdAt: at(minute) })

const hubThread = (id: string, minute: number, source: SessionSource): GeneralThreadPage['threads'][number] => ({ id, title: id, status: 'idle', source, createdAt: at(minute), updatedAt: at(minute), originAgentId: null, originAgentName: null, automationName: null, outcome: null, firstMessage: null })

// A full page: webhooks fill the list the screen holds, the older chats are on the hub only.
const BUSY = Array.from({ length: THREAD_PAGE_SIZE }, (_, index) => conversation(`w${index}`, 30 + index, 'trigger'))

const renderFeed = (conversations: Conversation[], filter: ThreadFilter) => renderHook(({ filter }: { filter: ThreadFilter }) => useGeneralThreads(CALLER, 'a', conversations, conversations.length < THREAD_PAGE_SIZE, filter), { initialProps: { filter } })

describe('the threads of one place', () => {
    beforeEach(() => fetchPage.mockReset())

    it('are filtered where they are when the list holds every thread', async () => {
        const { result } = await renderFeed([conversation('c1', 1, 'dashboard'), conversation('w1', 2, 'trigger')], { origin: 'webhook' })
        expect(result.current.threads.map(thread => thread.id)).toEqual(['w1'])
        expect(result.current.olderLeft).toBe(false)
        expect(result.current.settled).toBe(true)
        expect(fetchPage).not.toHaveBeenCalled()
    })

    it('are read from the hub when older threads are left there', async () => {
        fetchPage.mockResolvedValueOnce({ threads: [hubThread('c2', 2, 'dashboard'), hubThread('c1', 1, 'dashboard')], before: null })
        const { result } = await renderFeed(BUSY, { origin: 'chat' })
        await waitFor(() => expect(result.current.settled).toBe(true))
        expect(fetchPage).toHaveBeenCalledWith(CALLER, 'a', undefined, 'chat', undefined)
        expect(result.current.threads.map(thread => thread.id)).toEqual(['c2', 'c1'])
        expect(result.current.olderLeft).toBe(false)
    })

    it('go on from the cursor of the hub, and keep to the origin when a hub too old to filter sends them all', async () => {
        fetchPage.mockResolvedValueOnce({ threads: [hubThread('c3', 3, 'dashboard'), hubThread('w0', 30, 'trigger')], before: at(3) }).mockResolvedValueOnce({ threads: [hubThread('c1', 1, 'dashboard')], before: null })
        const { result } = await renderFeed(BUSY, { origin: 'chat' })
        await waitFor(() => expect(result.current.threads.map(thread => thread.id)).toEqual(['c3']))
        expect(result.current.olderLeft).toBe(true)

        await act(() => result.current.loadOlder())
        expect(fetchPage).toHaveBeenLastCalledWith(CALLER, 'a', at(3), 'chat', undefined)
        expect(result.current.threads.map(thread => thread.id)).toEqual(['c3', 'c1'])
        expect(result.current.olderLeft).toBe(false)
    })

    it('drop a page that comes back once another place is picked', async () => {
        let answerChats: (page: GeneralThreadPage) => void = () => {}
        fetchPage.mockImplementationOnce(() => new Promise(resolve => (answerChats = resolve))).mockResolvedValueOnce({ threads: [{ ...hubThread('r1', 1, 'schedule'), automationName: 'Weekly leads' }], before: null })
        const { result, rerender } = await renderFeed(BUSY, { origin: 'chat' })
        await rerender({ filter: { routine: { name: 'Weekly leads', byTitle: false } } })
        await act(async () => answerChats({ threads: [hubThread('c1', 2, 'dashboard')], before: null }))
        await waitFor(() => expect(result.current.threads.map(thread => thread.id)).toEqual(['r1']))
        expect(fetchPage).toHaveBeenLastCalledWith(CALLER, 'a', undefined, undefined, { name: 'Weekly leads', byTitle: false })
    })

    it('are, for a routine, its runs the list holds over the newest page the hub reads of them', async () => {
        const runs = Array.from({ length: THREAD_PAGE_SIZE }, (_, index) => ({ ...conversation(`r${index}`, 30 + index, 'schedule'), automationName: 'Weekly leads' }))
        fetchPage.mockResolvedValueOnce({ threads: [{ ...hubThread('r-old', 2, 'schedule'), automationName: 'Weekly leads' }], before: null })
        const { result } = await renderFeed(runs, { routine: { name: 'Weekly leads', byTitle: false } })
        await waitFor(() => expect(result.current.settled).toBe(true))
        expect(fetchPage).toHaveBeenCalledWith(CALLER, 'a', undefined, undefined, { name: 'Weekly leads', byTitle: false })
        expect(result.current.threads).toHaveLength(THREAD_PAGE_SIZE + 1)
        expect(result.current.threads.at(-1)?.id).toBe('r-old')
    })

    it('are, for General, its newest page by the time they were opened, with what the list knows of them over it', async () => {
        const answered = { ...hubThread('w29', 59, 'trigger'), status: 'idle' as const }
        fetchPage.mockResolvedValueOnce({ threads: [answered, hubThread('c1', 1, 'dashboard')], before: at(1) })
        const busy = BUSY.map(item => (item.id === 'w29' ? { ...item, status: 'working' as const } : item))
        const { result } = await renderFeed(busy, {})
        await waitFor(() => expect(fetchPage).toHaveBeenCalledWith(CALLER, 'a', undefined, undefined, undefined))
        await waitFor(() => expect(result.current.threads.at(-1)?.id).toBe('c1'))
        expect(result.current.threads.find(thread => thread.id === 'w29')?.status).toBe('working')
        expect(result.current.threads).toHaveLength(THREAD_PAGE_SIZE + 1)
        expect(result.current.olderLeft).toBe(true)
    })

    it('are, for General, taken from the list alone when it holds every thread', async () => {
        const { result } = await renderFeed([conversation('c1', 1, 'dashboard'), conversation('w1', 2, 'trigger')], {})
        expect(result.current.threads.map(thread => thread.id)).toEqual(['w1', 'c1'])
        expect(result.current.olderLeft).toBe(false)
        expect(fetchPage).not.toHaveBeenCalled()
    })
})

describe("the hub's pages of General", () => {
    beforeEach(() => fetchPage.mockReset())

    const renderList = (conversations: Conversation[]) => renderHook(({ conversations }: { conversations: Conversation[] }) => useGeneralThreads(CALLER, 'a', conversations, false), { initialProps: { conversations } })
    const ids = (threads: { id: string }[]) => threads.map(thread => thread.id)

    it('are read again from the newest when the list is: a thread gone since leaves', async () => {
        fetchPage.mockResolvedValueOnce({ threads: [hubThread('gone', 20, 'dashboard'), hubThread('c10', 10, 'dashboard')], before: at(10) })
        const { result, rerender } = await renderList(BUSY)
        await waitFor(() => expect(ids(result.current.threads)).toContain('gone'))

        fetchPage.mockResolvedValueOnce({ threads: [hubThread('c10', 10, 'dashboard')], before: at(10) })
        await act(async () => rerender({ conversations: [...BUSY] }))
        await waitFor(() => expect(ids(result.current.threads)).not.toContain('gone'))
        expect(fetchPage).toHaveBeenLastCalledWith(CALLER, 'a', undefined, undefined, undefined)
        expect(ids(result.current.threads)).toContain('c10')
        expect(result.current.olderLeft).toBe(true)
    })

    it('let go of a thread archived from its own page', async () => {
        fetchPage.mockResolvedValueOnce({ threads: [hubThread('c10', 10, 'dashboard')], before: at(10) })
        const { result } = await renderList(BUSY)
        await waitFor(() => expect(ids(result.current.threads)).toContain('c10'))

        await act(async () => result.current.forget('c10'))
        expect(ids(result.current.threads)).not.toContain('c10')
    })
})
