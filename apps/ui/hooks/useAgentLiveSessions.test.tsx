// @vitest-environment happy-dom
import { FOREMAN_AGENT_ID, type Conversation, type SessionHistoryEntry } from '@rerun/contracts'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

import type { SessionEntry } from '@/lib/board/types'

const board = vi.hoisted(() => ({ sessions: [] as SessionEntry[] }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: unknown) => unknown) => select({ sessions: board.sessions }) }))
vi.mock('@/app/api/_actions/foreman-conversation.actions', () => ({ listForemanConversationsAction: vi.fn() }))
vi.mock('@/app/api/_actions/session.actions', () => ({ listArchivedAgentSessionsAction: vi.fn() }))

const { useForemanThreadsStore } = await import('@/stores/foreman-threads.store')
const { useAgentLiveSessions } = await import('./useAgentLiveSessions')

function liveOf(agentId: string): SessionEntry[] {
    let seen: SessionEntry[] = []
    function Probe() {
        seen = useAgentLiveSessions(agentId)
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Probe)))
    act(() => root.unmount())
    return seen
}

describe('useAgentLiveSessions', () => {
    board.sessions = [
        { id: 's1', agentId: 'closer', originAgentId: null, status: 'awaiting_question' },
        { id: 's2', agentId: 'scout', originAgentId: null, status: 'working' },
    ]
    useForemanThreadsStore.setState({
        conversations: [
            { id: 'general', kind: 'general', status: 'idle' },
            { id: 'thread', kind: 'thread', status: 'awaiting_approval' },
            { id: null, kind: 'general', status: 'idle' },
        ] as Conversation[],
    })

    it("reads a coworker's from the board", () => {
        expect(liveOf('closer').map(session => session.id)).toEqual(['s1'])
    })

    // RER-1025: the Chief of Staff is not on the board, so its Needs you would stay empty.
    it("reads the Chief of Staff's from the list of its conversations", () => {
        expect(liveOf(FOREMAN_AGENT_ID)).toEqual([
            { id: 'general', agentId: FOREMAN_AGENT_ID, originAgentId: null, status: 'idle' },
            { id: 'thread', agentId: FOREMAN_AGENT_ID, originAgentId: null, status: 'awaiting_approval' },
        ])
    })

    // An older page may still hold a thread archived or deleted since: Needs you would keep it.
    it('leaves out a thread of the Chief of Staff deleted or archived since its page was read', () => {
        const held = useForemanThreadsStore.getState()
        useForemanThreadsStore.setState({
            conversations: [...held.conversations, { id: 'deleted', kind: 'thread', status: 'awaiting_question' }, { id: 'archived', kind: 'thread', status: 'awaiting_approval' }] as Conversation[],
            gone: new Set(['deleted']),
            archived: [{ id: 'archived' }] as SessionHistoryEntry[],
        })
        try {
            expect(liveOf(FOREMAN_AGENT_ID).map(session => session.id)).toEqual(['general', 'thread'])
        } finally {
            useForemanThreadsStore.setState({ conversations: held.conversations, gone: held.gone, archived: held.archived })
        }
    })
})
