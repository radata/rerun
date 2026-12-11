import { beforeEach, describe, expect, it, vi } from 'vitest'

import { adoptGeneralId, arriveTabs, closeOthers, loadFromStorage, moveTabs, saveToStorage, wasOpenedHere, type SessionTab } from '@/hooks/useSessionTabs'

// The suite runs in a bare Node environment: the storage is a map standing in for the browser's.
beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), clear: () => store.clear() })
})

function tab(n: number): SessionTab {
    return { uid: `uid-${n}`, id: `session-${n}`, title: `Conversation ${n}` }
}

describe('loadFromStorage', () => {
    it('keeps every stored tab, however many, with the active one', () => {
        const threads = Array.from({ length: 15 }, (_, i) => tab(i))
        localStorage.setItem('session-tabs-a1', JSON.stringify({ tabs: threads, activeIndex: 2, pinned: 'general' }))
        const loaded = loadFromStorage('a1')
        expect(loaded?.tabs.map(t => t.kind ?? t.id)).toEqual(['general', ...threads.map(t => t.id)])
        expect(loaded?.tabs[loaded.activeIndex].id).toBe('session-1')
    })
})

describe('arriveTabs', () => {
    const general: SessionTab = { uid: 'general:a1', id: null, title: 'General', kind: 'general' }
    const draft = (n: number): SessionTab => ({ uid: `draft-${n}`, id: null, title: 'New conversation' })
    const arrival = (openIds: string[]) => ({ openIds, activeId: undefined, resume: null })
    const keepNone = () => false

    it('keeps a draft dragged first, and one between two threads, after the thread it followed', () => {
        const state = { tabs: [general, draft(1), tab(1), draft(2), tab(2)], activeIndex: 1 }
        const arrived = arriveTabs(state, arrival(['session-2', 'session-1', 'session-3']), [], keepNone)
        expect(arrived.tabs.map(t => t.uid)).toEqual(['general:a1', 'draft-1', 'uid-2', 'uid-1', 'draft-2', expect.any(String)])
        expect(arrived.tabs[arrived.activeIndex].uid).toBe('draft-1')
    })

    it('keeps a draft opened last at the end', () => {
        const state = { tabs: [general, tab(1), tab(2), draft(1)], activeIndex: 3 }
        expect(arriveTabs(state, arrival(['session-1', 'session-2']), [], keepNone).tabs.map(t => t.uid)).toEqual(['general:a1', 'uid-1', 'uid-2', 'draft-1'])
    })
})

describe('closeOthers', () => {
    const general: SessionTab = { uid: 'general:a1', id: null, title: 'General', kind: 'general' }

    it('keeps General, the thread picked and the ones still working, and shows the one picked', () => {
        const threads = Array.from({ length: 6 }, (_, i) => tab(i))
        const closed = closeOthers({ tabs: [general, ...threads], activeIndex: 6 }, 2, t => t.id === 'session-4')
        expect(closed.tabs).toEqual([general, threads[1], threads[4]])
        expect(closed.activeIndex).toBe(1)
    })

    it('closes a draft nobody has written in, like any other thread', () => {
        const draft: SessionTab = { uid: 'draft', id: null, title: 'New conversation' }
        const closed = closeOthers({ tabs: [general, tab(1), draft], activeIndex: 2 }, 1, () => false)
        expect(closed.tabs).toEqual([general, tab(1)])
    })
})

describe('moveTabs', () => {
    const general: SessionTab = { uid: 'general:a1', id: null, title: 'General', kind: 'general' }
    const state = { tabs: [general, tab(1), tab(2), tab(3), tab(4)], activeIndex: 2 }

    it('puts a thread at its new place, the active one followed', () => {
        const moved = moveTabs(state, 4, 1)
        expect(moved.tabs.map(t => t.uid)).toEqual(['general:a1', 'uid-4', 'uid-1', 'uid-2', 'uid-3'])
        expect(moved.tabs[moved.activeIndex]).toBe(state.tabs[2])
        expect(moveTabs(state, 2, 4).activeIndex).toBe(4)
    })

    it('never moves General, nor anything before it or out of the row', () => {
        expect(moveTabs(state, 0, 2)).toBe(state)
        expect(moveTabs(state, 3, 0)).toBe(state)
        expect(moveTabs(state, 3, 9)).toBe(state)
        expect(moveTabs(state, 3, 3)).toBe(state)
    })
})

describe('General', () => {
    const general: SessionTab = { uid: 'general:a1', id: null, title: 'General', kind: 'general' }

    it('comes back in front of a stored list, with the active thread shifted past it', () => {
        localStorage.setItem('session-tabs-a1', JSON.stringify({ tabs: [tab(1), tab(2)], activeIndex: 1 }))
        const loaded = loadFromStorage('a1')
        expect(loaded?.tabs.map(t => t.kind ?? t.id)).toEqual(['general', 'session-1', 'session-2'])
        expect(loaded?.tabs[0].id).toBeNull()
        expect(loaded?.activeIndex).toBe(2)
    })

    it('learns its row id, and folds a thread tab opened on that id into the pinned tab', () => {
        const opened: SessionTab = { uid: 'uid-general-row', id: 'general-row', title: 'General' }
        const state = { tabs: [general, tab(1), opened], activeIndex: 2 }

        const adopted = adoptGeneralId(state, 'general-row')

        expect(adopted.tabs.map(t => t.id)).toEqual(['general-row', 'session-1'])
        expect(adopted.tabs[0].kind).toBe('general')
        expect(adopted.activeIndex).toBe(0)
        expect(adoptGeneralId({ tabs: [general, tab(1)], activeIndex: 1 }, 'general-row').activeIndex).toBe(1)
        expect(adoptGeneralId(adopted, 'general-row')).toBe(adopted)
    })

    it('is never written to storage, and a saved index already counts it', () => {
        saveToStorage('a1', { tabs: [general, tab(1)], activeIndex: 1 })
        const stored = JSON.parse(localStorage.getItem('session-tabs-a1')!)
        expect(stored.tabs.map((t: SessionTab) => t.id)).toEqual(['session-1'])
        expect(stored.pinned).toBe('general')
        expect(loadFromStorage('a1')?.activeIndex).toBe(1)
    })
})

describe('wasOpenedHere', () => {
    const general: SessionTab = { uid: 'general:a1', id: null, title: 'General', kind: 'general' }

    it('is false for a coworker whose chat never opened in this browser', () => {
        expect(wasOpenedHere('a1')).toBe(false)
    })

    it('is true once its tabs were saved, on General alone or on a thread', () => {
        saveToStorage('a1', { tabs: [general], activeIndex: 0 })
        saveToStorage('a2', { tabs: [general, tab(1)], activeIndex: 1 })
        expect(wasOpenedHere('a1')).toBe(true)
        expect(wasOpenedHere('a2')).toBe(true)
        expect(wasOpenedHere('a3')).toBe(false)
    })

    it('is false when the storage cannot be read', () => {
        vi.stubGlobal('localStorage', {
            getItem: () => {
                throw new Error('denied')
            },
        })
        expect(wasOpenedHere('a1')).toBe(false)
    })
})
