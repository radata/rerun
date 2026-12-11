// @vitest-environment happy-dom
import { act, createElement, type ReactNode, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SessionHistoryEntry, SessionHistoryPage, ThreadPlaces } from '@rerun/contracts'
import type { HistoryOptions } from '@/lib/chat/history-filter'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})

const listAgentSessionsAction = vi.hoisted(() => vi.fn<(agentId: string, filter?: string, before?: string, options?: HistoryOptions) => Promise<SessionHistoryPage>>())
const places = vi.hoisted(() => ({ current: null as ThreadPlaces | null }))
const attention = vi.hoisted(() => ({ current: [] as { id: string; title: string; status: string }[] }))
const archiveConversationAction = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })))
const restoreConversationAction = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })))
const listArchivedAgentSessionsAction = vi.hoisted(() => vi.fn(async () => ({ entries: [] as SessionHistoryEntry[], total: 0 })))
const adoptEngineSessionAction = vi.hoisted(() => vi.fn<(agentId: string, engineSessionId: string, title: string) => Promise<string>>())
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/app/api/_actions/session.actions', () => ({ listAgentSessionsAction, listAgentThreadPlacesAction: vi.fn(async () => places.current), adoptEngineSessionAction, listArchivedAgentSessionsAction, archiveConversationAction, restoreConversationAction, deleteConversationAction: vi.fn(), conversationsDeletableAction: vi.fn(async () => true) }))
const unseen = vi.hoisted(() => ({ runs: [] as { session_id: string; agent_id: string }[], prefs: {} as unknown }))
vi.mock('@/stores/unseen-runs.store', () => ({ useUnseenRunsStore: (select: (state: unknown) => unknown) => select({ runs: unseen.runs, markSeen: vi.fn() }) }))
vi.mock('@/hooks/useNotificationPrefs', async () => {
    const { normalizeNotificationPrefs } = await import('@rerun/contracts')
    return { useNotificationPrefs: () => ({ prefs: normalizeNotificationPrefs(unseen.prefs) }) }
})
vi.mock('@/hooks/useAttentionSessions', () => ({ useAttentionSessions: () => attention.current }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: unknown) => unknown) => select({ sessions: [], setSessionStatus: vi.fn(), markSessionsHandled: vi.fn() }) }))
vi.mock('@/components/dialogs/ConfirmDialog', () => ({ ConfirmDialog: ({ children }: { children: ReactNode }) => children }))
vi.mock('@rerun/ui/inbox', () => ({ InboxRow: () => null }))
vi.mock('@rerun/ui/primitives', async importOriginal => ({
    ...(await importOriginal<object>()),
    ScrollFade: ({ children, scrollRef }: { children: ReactNode; scrollRef?: RefObject<HTMLDivElement | null> }) => createElement('div', { ref: scrollRef }, children),
}))

type Observed = { callback: IntersectionObserverCallback; disconnected: boolean }
let observers: Observed[] = []
class FakeIntersectionObserver {
    private observed: Observed
    constructor(callback: IntersectionObserverCallback) {
        this.observed = { callback, disconnected: false }
        observers.push(this.observed)
    }
    observe() {}
    disconnect() {
        this.observed.disconnected = true
    }
}

const { AgentChatsList } = await import('./AgentChatsList')
// happy-dom cancels the Web Animations motion starts, and vitest reports each cancel as an error.
const { MotionGlobalConfig } = await import('motion')
MotionGlobalConfig.skipAnimations = true

const minutesAgo = (minutes: number) => new Date(Date.parse('2026-11-23T12:00:00Z') - minutes * 60_000).toISOString()

const entry = (id: string, updatedAt: string): SessionHistoryEntry => ({
    id,
    agentId: 'a',
    engineSessionId: `engine-${id}`,
    title: `${id} title`,
    status: 'idle',
    updatedAt,
    source: 'dashboard',
    originAgentId: null,
    originAgentName: null,
    automationName: null,
    outcome: null,
    kind: 'thread',
    createdAt: updatedAt,
    firstMessage: null,
    archivedAt: null,
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    observers = []
    listAgentSessionsAction.mockReset()
    places.current = { chats: 2, fromCoworkers: 1, routines: [{ name: 'Daily digest', byTitle: false, source: 'schedule', runs: 3, lastFailed: true }] }
    attention.current = []
    unseen.runs = []
    unseen.prefs = {}
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
})

const onThreadGone = vi.fn()
const onSelect = vi.fn()

async function render(initialFilter: 'all' | 'needs' = 'all', extra: { pinned?: ReactNode; labels?: { title: string; create: string } } = {}) {
    await act(async () => {
        root.render(createElement(AgentChatsList, { agentId: 'a', agentName: 'Closer', activeSessionId: null, initialFilter, onSelect, onRename: vi.fn(), onThreadGone, onCreateNew: vi.fn(), onClose: vi.fn(), ...extra }))
    })
}

async function scrollToTheEnd() {
    await act(async () => {
        observers.filter(observed => !observed.disconnected).at(-1)?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    })
}

const titles = () => [...container.querySelectorAll('button span.truncate.text-sm')].map(node => node.textContent)

const chip = (label: string) => [...container.querySelectorAll('button')].find(button => button.textContent?.startsWith(label))!

describe('AgentChatsList', () => {
    const notOpened = () => [...container.querySelectorAll('[role="img"][aria-label="Not opened yet"]')].map(dot => dot.closest('button')?.querySelector('span.truncate')?.textContent)

    // RER-927: the threads its coworker's number counts are the ones marked, and none under « Only when I am needed ».
    it('marks the threads its coworker\'s number counts', async () => {
        unseen.runs = [{ session_id: 't1', agent_id: 'a' }]
        listAgentSessionsAction.mockResolvedValue({ entries: [entry('t1', minutesAgo(1)), entry('t2', minutesAgo(2))], before: null })
        await render()

        expect(notOpened()).toEqual(['t1 title'])
        const weightOf = (title: string) => [...container.querySelectorAll('button span.truncate.text-sm')].find(node => node.textContent === title)?.className
        expect(weightOf('t1 title')).toContain('font-semibold')
        expect(weightOf('t2 title')).toContain('font-medium')
    })

    it('marks none under « Only when I am needed »', async () => {
        unseen.runs = [{ session_id: 't1', agent_id: 'a' }]
        unseen.prefs = { version: 2, scope: 'needed' }
        listAgentSessionsAction.mockResolvedValue({ entries: [entry('t1', minutesAgo(1)), entry('t2', minutesAgo(2))], before: null })
        await render()

        expect(notOpened()).toEqual([])
    })

    it('archives a thread in one click: it folds into Archived, its tab closes, and Undo brings it back', async () => {
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1)), entry('t2', minutesAgo(2))], before: null })
        await render()

        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Archive t1 title"]')!.click())

        expect(archiveConversationAction).toHaveBeenCalledWith('t1')
        expect(onThreadGone).toHaveBeenCalledWith('t1')
        expect(titles()).toEqual(['t2 title'])
        expect(chip('Archived').textContent).toBe('Archived1')
        expect(container.textContent).toContain('Thread archived')

        await act(async () => chip('Undo').click())

        expect(restoreConversationAction).toHaveBeenCalledWith('t1')
        expect(titles()).toEqual(['t1 title', 't2 title'])
        expect(container.textContent).not.toContain('Archived1')
    })

    it('loads the older threads from the cursor as the end of the list comes into view, once each', async () => {
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1)), entry('t2', minutesAgo(2))], before: minutesAgo(2) })
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t2', minutesAgo(2)), entry('t3', minutesAgo(3))], before: null })
        await render()

        await scrollToTheEnd()

        expect(listAgentSessionsAction).toHaveBeenLastCalledWith('a', 'chats', minutesAgo(2), undefined)
        expect(titles()).toEqual(['t1 title', 't2 title', 't3 title'])

        await scrollToTheEnd()
        expect(listAgentSessionsAction).toHaveBeenCalledTimes(2)
    })

    it('stops when a page brings nothing new', async () => {
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: minutesAgo(1) })
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: minutesAgo(1) })
        await render()

        await scrollToTheEnd()
        await scrollToTheEnd()

        expect(listAgentSessionsAction).toHaveBeenCalledTimes(2)
    })

    it('drops an older page that arrives after the place changed', async () => {
        let resolveOlder: (page: SessionHistoryPage) => void = () => {}
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: minutesAgo(1) })
        listAgentSessionsAction.mockReturnValueOnce(new Promise(resolve => (resolveOlder = resolve)))
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [{ ...entry('peer', minutesAgo(5)), source: 'agent' }], before: null })
        await render()
        await scrollToTheEnd()

        await act(async () => chip('From coworkers').click())
        await act(async () => resolveOlder({ entries: [{ ...entry('stale', minutesAgo(9)), source: 'agent' }], before: null }))

        expect(listAgentSessionsAction).toHaveBeenLastCalledWith('a', 'coworkers', undefined, undefined)
        expect(titles()).toEqual(['peer title'])
    })

    it('keeps From coworkers when none is counted: a conversation left on the engine alone still shows there', async () => {
        places.current = { ...places.current!, fromCoworkers: 0 }
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: null })
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [{ ...entry('peer', minutesAgo(5)), id: null, source: 'agent' }], before: null })
        await render()

        expect(chip('From coworkers').textContent?.trim()).toBe('From coworkers')
        await act(async () => chip('From coworkers').click())

        expect(titles()).toEqual(['peer title'])
    })

    it('offers to try again when an older page fails', async () => {
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: minutesAgo(1) })
        listAgentSessionsAction.mockRejectedValueOnce(new Error('down'))
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t2', minutesAgo(2))], before: null })
        await render()

        await scrollToTheEnd()
        const retry = [...container.querySelectorAll('button')].find(button => button.textContent === "Couldn't load older threads. Try again")
        expect(retry).toBeDefined()

        await act(async () => retry!.click())
        await scrollToTheEnd()

        expect(titles()).toEqual(['t1 title', 't2 title'])
    })

    it('opens on Chats, and lists the runs of one routine under its own line, counted', async () => {
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: null })
        const run = { ...entry('r1', minutesAgo(3)), source: 'schedule' as const, automationName: 'Daily digest' }
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [run], before: null })
        await render()

        expect(listAgentSessionsAction).toHaveBeenCalledWith('a', 'chats', undefined, undefined)
        expect(chip('Chats').getAttribute('aria-current')).toBe('page')
        expect(chip('Daily digest').textContent).toBe('Daily digest3')

        await act(async () => chip('Daily digest').click())

        expect(listAgentSessionsAction).toHaveBeenLastCalledWith('a', 'automations', undefined, { routine: { name: 'Daily digest', byTitle: false } })
        expect(titles()).toEqual(['r1 title'])
        expect(container.textContent).not.toContain('Archived')
    })

    it('opens on Needs you when a request waits, without reading the history', async () => {
        attention.current = [{ id: 'w1', title: 'Which discount?', status: 'awaiting_question' }]
        await render()

        expect(chip('Needs you').getAttribute('aria-current')).toBe('page')
        expect(listAgentSessionsAction).not.toHaveBeenCalled()
    })

    it('searches every thread of the coworker once the typing pauses, and the field closes when left empty', async () => {
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: null })
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('old', minutesAgo(900))], before: null })
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: null })
        await render()

        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Search threads"]')!.click())
        const field = container.querySelector<HTMLInputElement>('input[aria-label="Search threads"]')!
        await act(async () => {
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
            setValue.call(field, 'old')
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => new Promise(resolve => setTimeout(resolve, 300)))

        expect(listAgentSessionsAction).toHaveBeenLastCalledWith('a', 'all', undefined, { query: 'old' })
        expect(titles()).toEqual(['old title'])
        expect(container.querySelector('[aria-current="page"]')).toBeNull()

        await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))

        expect(container.querySelector('input[aria-label="Search threads"]')).toBeNull()
        expect(titles()).toEqual(['t1 title'])
    })

    it('says so when a conversation another coworker opened cannot be adopted, and lets it be clicked again', async () => {
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: null })
        listAgentSessionsAction.mockResolvedValueOnce({ entries: [{ ...entry('peer', minutesAgo(5)), id: null, source: 'agent', originAgentId: 'scout', originAgentName: 'Scout' }], before: null })
        adoptEngineSessionAction.mockRejectedValueOnce(new Error('engine unreachable'))
        await render()
        await act(async () => chip('From coworkers').click())
        const row = () => [...container.querySelectorAll('button')].find(button => button.textContent?.includes('peer title'))!

        await act(async () => row().click())

        expect(adoptEngineSessionAction).toHaveBeenCalledWith('a', 'engine-peer', 'peer title')
        expect(onSelect).not.toHaveBeenCalled()
        expect(toastError).toHaveBeenCalledWith('Something went wrong. Please try again.')
        expect(row().disabled).toBe(false)
    })

    // RER-1025: the Chief of Staff's General has no tab of its own, so it sits on top of its chats.
    describe('with a pinned row, as the Chief of Staff', () => {
        const general = createElement('p', { 'data-testid': 'general' }, 'General')
        const pinnedShown = () => container.querySelector('[data-testid="general"]') !== null

        it('shows it on top of Chats, and in place of the line that says there is none', async () => {
            listAgentSessionsAction.mockResolvedValueOnce({ entries: [], before: null })
            await render('all', { pinned: general, labels: { title: 'Conversations', create: 'New conversation' } })

            expect(pinnedShown()).toBe(true)
            expect(container.textContent).not.toContain('No chat yet.')
            expect(container.textContent).toContain('Conversations')
            expect(container.querySelector('button[aria-label="New conversation"]')).not.toBeNull()
        })

        it('leaves it out of a routine and of Needs you', async () => {
            listAgentSessionsAction.mockResolvedValueOnce({ entries: [entry('t1', minutesAgo(1))], before: null })
            listAgentSessionsAction.mockResolvedValueOnce({ entries: [{ ...entry('r1', minutesAgo(3)), source: 'schedule' as const, automationName: 'Daily digest' }], before: null })
            await render('all', { pinned: general })

            expect(titles()).toEqual(['t1 title'])
            expect(pinnedShown()).toBe(true)
            await act(async () => chip('Daily digest').click())
            expect(pinnedShown()).toBe(false)
            await act(async () => chip('Needs you').click())
            expect(pinnedShown()).toBe(false)
        })
    })
})
