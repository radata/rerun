// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { actions, ADMIN, agent, db, MEMBER, resetBoard, space } from './board-store.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { toast } from 'sonner'
import { useBoardStore } from '../board.store'

beforeEach(resetBoard)

describe('the board writes for a member who only uses the Box', () => {
    const REASON = 'Only an admin or a manager of this Box can do this'

    beforeEach(() => {
        useBoardStore.setState({
            spaces: [space('used', 0, 7), space('managed', 9, 16)],
            agents: [agent('scout', 'used', 1, 1), agent('writer', 'managed', 10, 1)],
            spaceGrants: [{ space_id: 'managed', user_id: 'member', access: 'manage' }],
        })
    })

    const positionOf = (id: string) => useBoardStore.getState().agents.find(a => a.id === id)?.position

    it('does not move a coworker out of a Box they only use, nor write it', () => {
        useBoardStore.getState().moveAgent('scout', { col: 3, row: 3 }, 'used', MEMBER)
        useBoardStore.getState().moveAgent('scout', { col: 11, row: 4 }, 'managed', MEMBER)
        expect(positionOf('scout')).toEqual({ col: 1, row: 1 })
        expect(db.fake.writes('agents')).toEqual([])
        expect(toast.error).toHaveBeenCalledWith(expect.objectContaining({ props: { refusal: { error: REASON, code: 'boxManagerOnly' } } }), expect.anything())
    })

    it('does not drop a coworker in a Box they only use', () => {
        useBoardStore.getState().moveAgent('writer', { col: 3, row: 3 }, 'used', MEMBER)
        expect(useBoardStore.getState().agents.find(a => a.id === 'writer')).toMatchObject({ spaceId: 'managed', position: { col: 10, row: 1 } })
        expect(db.fake.writes('agents')).toEqual([])
    })

    it('moves a coworker inside a Box they manage', () => {
        useBoardStore.getState().moveAgent('writer', { col: 12, row: 3 }, 'managed', MEMBER)
        expect(positionOf('writer')).toEqual({ col: 12, row: 3 })
        expect(db.fake.writes('agents').map(w => w.payload)).toEqual([{ col: 12, row: 3, space_id: 'managed' }])
    })

    it('drops the rank a coworker had in the list when the board moves it to another Box', () => {
        useBoardStore.setState(state => ({ agents: state.agents.map(a => (a.id === 'scout' ? { ...a, sidebarOrder: 2 } : a)) }))
        useBoardStore.getState().moveAgent('scout', { col: 11, row: 4 }, 'managed', ADMIN)
        expect(useBoardStore.getState().agents.find(a => a.id === 'scout')).toMatchObject({ spaceId: 'managed', sidebarOrder: null })
        expect(db.fake.writes('agents').map(w => w.payload)).toEqual([{ col: 11, row: 4, space_id: 'managed', sidebar_order: null }])
    })

    it('does not resize, move, rename or delete a Box they only use', async () => {
        const { renameSpaceAction, deleteSpaceAction } = await import('@/app/api/_actions/space.actions')
        const store = useBoardStore.getState()
        store.updateSpace('used', { col_end: 9 }, MEMBER)
        store.moveSpace('used', { col_start: 0, row_start: 20, col_end: 7, row_end: 29 }, MEMBER)
        store.renameSpace('used', 'Mine now', MEMBER)
        store.deleteSpace('used', MEMBER)

        expect(useBoardStore.getState().spaces.find(s => s.id === 'used')).toMatchObject({ col_start: 0, row_start: 0, col_end: 7, row_end: 9 })
        expect(db.fake.writes('spaces')).toEqual([])
        expect(db.fake.writes('agents')).toEqual([])
        expect(renameSpaceAction).not.toHaveBeenCalled()
        expect(deleteSpaceAction).not.toHaveBeenCalled()
    })

    it('does not send a coworker to a Box they only use from the menu', async () => {
        const { moveAgentAction } = await import('@/app/api/_actions/agent.actions')
        useBoardStore.getState().moveAgentToBox('writer', 'used', MEMBER)
        useBoardStore.getState().moveAgentToBox('scout', 'managed', MEMBER)
        expect(moveAgentAction).not.toHaveBeenCalled()
    })

    it('places a new coworker only in a Box they manage', async () => {
        actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
        useBoardStore.getState().beginAgentPlacement({ name: 'Scout', serviceSlugs: [] })
        useBoardStore.getState().confirmPlacement({ col: 3, row: 3 }, MEMBER)
        expect(useBoardStore.getState().placement?.placed).toEqual([])
        expect(actions.createAgentWithSetupAction).not.toHaveBeenCalled()

        useBoardStore.getState().confirmPlacement({ col: 12, row: 4 }, MEMBER)
        await vi.waitFor(() => expect(useBoardStore.getState().placement).toBeNull())
        expect(actions.createAgentWithSetupAction).toHaveBeenCalledWith(expect.objectContaining({ spaceId: 'managed' }))
    })

    it('lets an admin write every Box', () => {
        useBoardStore.getState().updateSpace('used', { col_end: 8 }, ADMIN)
        expect(db.fake.writes('spaces').map(w => w.payload)).toEqual([{ col_end: 8 }])
    })
})

describe('markSessionsHandled', () => {
    const sessions = [
        { id: 'error', agentId: 'a1', status: 'error' },
        { id: 'approval', agentId: 'a1', status: 'awaiting_approval' },
        { id: 'working', agentId: 'a1', status: 'working' },
    ] as ReturnType<typeof useBoardStore.getState>['sessions']
    const statusOf = (id: string) => useBoardStore.getState().sessions.find(s => s.id === id)?.status

    beforeEach(() => useBoardStore.setState({ sessions }))

    it('puts aside every session that waits, never one back at work', () => {
        useBoardStore.getState().markSessionsHandled(['error', 'approval', 'working'])
        expect([statusOf('error'), statusOf('approval'), statusOf('working')]).toEqual(['idle', 'idle', 'working'])
    })

    it('leaves a session whose status is not among the ones asked', () => {
        useBoardStore.getState().markSessionsHandled(['error', 'approval'], new Set(['error', 'awaiting_ack']))
        expect([statusOf('error'), statusOf('approval')]).toEqual(['idle', 'awaiting_approval'])
        expect(JSON.stringify(db.fake.chains)).toContain('awaiting_ack')
        expect(JSON.stringify(db.fake.chains)).not.toContain('awaiting_approval')
    })

    it('puts aside a conversation of the Chief of Staff, which is not on the board, under the same guard', () => {
        useBoardStore.getState().markSessionsHandled(['approval', 'chief'], new Set(['error', 'awaiting_ack']))
        const write = JSON.stringify(db.fake.chains)
        expect(write).toContain('chief')
        expect(write).toContain('awaiting_ack')
        expect(write).not.toContain('"approval"')
        expect(statusOf('approval')).toBe('awaiting_approval')
    })
})

describe('a write the board shows before it lands', () => {
    it('puts back what a failed « Mark as read » cleared, and says so', async () => {
        useBoardStore.setState({ sessions: [{ id: 'approval', agentId: 'a1', status: 'awaiting_approval' }] as ReturnType<typeof useBoardStore.getState>['sessions'] })
        db.refusing.add('sessions')

        useBoardStore.getState().markSessionsHandled(['approval'])

        await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
        expect(useBoardStore.getState().sessions[0].status).toBe('awaiting_approval')
    })

    it('gives a coworker its name back when the rename is refused, and says so', async () => {
        const { renameAgentAction } = await import('@/app/api/_actions/agent.actions')
        vi.mocked(renameAgentAction).mockRejectedValue(new Error('refused'))
        useBoardStore.setState({ agents: [agent('writer', 's1', 1, 1)] })

        useBoardStore.getState().renameAgent('writer', 'Scribe')
        expect(useBoardStore.getState().agents[0].name).toBe('Scribe')

        await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
        expect(useBoardStore.getState().agents[0].name).toBe('writer')
    })

    it('says so when a Box cannot be renamed', async () => {
        const { renameSpaceAction } = await import('@/app/api/_actions/space.actions')
        vi.mocked(renameSpaceAction).mockRejectedValue(new Error('refused'))
        useBoardStore.setState({ spaces: [space('s1', 0, 7)] })

        useBoardStore.getState().renameSpace('s1', 'Sales', ADMIN)

        await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
    })

    it('puts a resized Box back to the size it had when the drag started', async () => {
        useBoardStore.setState({ spaces: [space('s1', 0, 7)] })
        db.refusing.add('spaces')
        const store = useBoardStore.getState()

        store._setResizingSpaceId('s1')
        store._localUpdateSpace('s1', { col_end: 12 })
        store._setResizingSpaceId(null)
        store.updateSpace('s1', { col_start: 0, col_end: 12, row_start: 0, row_end: 9 }, ADMIN)

        await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
        expect(useBoardStore.getState().spaces[0]).toMatchObject({ col_start: 0, col_end: 7 })
    })
})

describe('removeAgent', () => {
    const session = (id: string, agentId: string) => ({ id, agentId, status: 'working' }) as never

    it('drops the coworker and its conversations from the board before the deletion answers', () => {
        actions.deleteAgentAction.mockReturnValue(new Promise(() => {}))
        useBoardStore.setState({ agents: [agent('gone', 's1', 1, 1), agent('kept', 's1', 2, 1)], sessions: [session('a', 'gone'), session('b', 'kept')], selectedAgentId: 'gone' })

        useBoardStore.getState().removeAgent('gone')

        const state = useBoardStore.getState()
        expect(actions.deleteAgentAction).toHaveBeenCalledWith('gone')
        expect(state.agents.map(a => a.id)).toEqual(['kept'])
        expect(state.sessions.map(s => s.id)).toEqual(['b'])
        expect(state.selectedAgentId).toBeNull()
    })

    it('puts the coworker back when the deletion fails', async () => {
        actions.deleteAgentAction.mockRejectedValue(new Error('refused'))
        useBoardStore.setState({ agents: [agent('gone', 's1', 1, 1)], sessions: [session('a', 'gone')] })

        useBoardStore.getState().removeAgent('gone')
        await vi.waitFor(() => expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['gone']))
        expect(useBoardStore.getState().sessions.map(s => s.id)).toEqual(['a'])
    })
})

// RER-884: the error of a coworker is put aside by hand, its other conversations left as they are.
describe('a coworker in error', () => {
    const failed = { id: 'failed', agentId: 'a1', originAgentId: 'a0', status: 'error' as const }

    beforeEach(() => {
        useBoardStore.setState({ agents: [{ ...agent('a1', 's1', 1, 1), status: 'error' }], sessions: [failed, { id: 'run', agentId: 'a1', originAgentId: null, status: 'idle' }] })
        useBoardStore.getState()._recomputeAgentStatus('a1')
    })

    it('is cleared by hand on its conversations in error alone, never on one at work', () => {
        useBoardStore.setState(state => ({ sessions: [...state.sessions, { id: 'asks', agentId: 'a1', originAgentId: null, status: 'awaiting_question' }] }))
        useBoardStore.getState().clearAgentErrors('a1')

        expect(useBoardStore.getState().sessions.map(s => [s.id, s.status])).toEqual([
            ['failed', 'idle'],
            ['run', 'idle'],
            ['asks', 'awaiting_question'],
        ])
        expect(db.fake.writes('sessions')).toEqual([
            {
                method: 'update',
                payload: { status: 'idle' },
                filters: [
                    { table: 'sessions', method: 'in', args: ['id', ['failed']] },
                    { table: 'sessions', method: 'in', args: ['status', ['error']] },
                ],
            },
        ])
    })

    it('shows again when a conversation of its fails after it was cleared', () => {
        useBoardStore.getState().clearAgentErrors('a1')
        expect(useBoardStore.getState().agents[0].status).toBe('idle')
        useBoardStore.getState()._onSessionUpdate({ id: 'run', agentId: 'a1', originAgentId: null, status: 'error' })
        expect(useBoardStore.getState().agents[0].status).toBe('error')
    })
})
