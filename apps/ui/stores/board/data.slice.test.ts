// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { agent, beginTemplate, db, resetBoard, space } from './board-store.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { agentFromRow } from '@/lib/board/types'
import { useBoardStore } from '../board.store'

beforeEach(resetBoard)

describe('a Box the board never loaded', () => {
    it('reads the board again when an unknown Box is updated, then reframes', async () => {
        const hydrate = vi.fn().mockResolvedValue(undefined)
        useBoardStore.setState({ spaces: [space('s1', 0, 7)], hydrate, recenterSignal: 3 })
        useBoardStore.getState()._realtimeUpdateSpace({ ...space('opened', 9, 16), workspace_id: 7 })
        expect(hydrate).toHaveBeenCalledWith(7)
        await vi.waitFor(() => expect(useBoardStore.getState().recenterSignal).toBe(4))
        expect(useBoardStore.getState().spaces.map(s => s.id)).toEqual(['s1'])
    })

    it('does not reframe under a placement in progress', async () => {
        const hydrate = vi.fn().mockResolvedValue(undefined)
        useBoardStore.setState({ spaces: [], hydrate, recenterSignal: 3 })
        beginTemplate(['Scout'])
        useBoardStore.getState()._realtimeUpdateSpace(space('opened', 9, 16))
        await vi.waitFor(() => expect(hydrate).toHaveBeenCalled())
        await Promise.resolve()
        expect(useBoardStore.getState().recenterSignal).toBe(3)
    })

    it('updates a known Box in place without reading the board again', () => {
        const hydrate = vi.fn()
        useBoardStore.setState({ spaces: [space('s1', 0, 7)], hydrate })
        useBoardStore.getState()._realtimeUpdateSpace({ ...space('s1', 0, 7), name: 'Renamed' })
        expect(hydrate).not.toHaveBeenCalled()
        expect(useBoardStore.getState().spaces[0]).toMatchObject({ name: 'Renamed' })
    })
})

describe('reconcileBoard', () => {
    const agentRow = (id: string, spaceId: string, col: number, overrides: Record<string, unknown> = {}) => ({
        id,
        name: id,
        handle: id,
        description: null,
        template_id: null,
        status: 'idle' as const,
        col,
        row: 1,
        workspace_id: 7,
        space_id: spaceId,
        created_at: '',
        disabled_at: null,
        disabled_reason: null,
        sidebar_order: null,
        look: null,
        ...overrides,
    })
    const spaceRow = (id: string, colStart: number, colEnd: number) => ({ ...space(id, colStart, colEnd), visibility: 'workspace', sidebar_order: null })
    const loaded = (agents: ReturnType<typeof agentRow>[], spaces: ReturnType<typeof spaceRow>[]) =>
        useBoardStore.setState({ agents: agents.map(agentFromRow), spaces, hydrated: true })

    it('adds a coworker created while Realtime was down', async () => {
        loaded([agentRow('scout', 's1', 1)], [spaceRow('s1', 0, 7)])
        db.rows = { agents: [agentRow('scout', 's1', 1), agentRow('missed', 's1', 3)], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['scout', 'missed'])
    })

    it('updates a coworker renamed elsewhere and drops one deleted elsewhere', async () => {
        loaded([agentRow('scout', 's1', 1), agentRow('gone', 's1', 3)], [spaceRow('s1', 0, 7)])
        db.rows = { agents: [agentRow('scout', 's1', 1, { name: 'Scout II' })], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents.map(a => [a.id, a.name])).toEqual([['scout', 'Scout II']])
    })

    it('keeps a coworker Realtime brought while the board was being read', async () => {
        loaded([agentRow('scout', 's1', 1)], [spaceRow('s1', 0, 7)])
        db.rows = { agents: [agentRow('scout', 's1', 1)], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        db.onRead = table => {
            if (table === 'agents') useBoardStore.getState()._onAgentInsert(agentFromRow(agentRow('fresh', 's1', 3)))
        }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['scout', 'fresh'])
    })

    it('does not bring back a coworker deleted while the board was being read', async () => {
        loaded([agentRow('scout', 's1', 1), agentRow('gone', 's1', 3)], [spaceRow('s1', 0, 7)])
        db.rows = { agents: [agentRow('scout', 's1', 1), agentRow('gone', 's1', 3)], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        db.onRead = table => {
            if (table === 'agents') useBoardStore.getState()._onAgentDelete('gone')
        }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['scout'])
    })

    // Realtime sends the DELETE of every workspace, with only an id (RER-796).
    it('changes nothing when a row of another workspace is deleted', () => {
        loaded([agentRow('scout', 's1', 1)], [spaceRow('s1', 0, 7)])
        useBoardStore.getState()._onSessionInsert({ id: 'session-1', agentId: 'scout', originAgentId: null, status: 'working', limitResumesAt: null })
        const before = useBoardStore.getState()
        before._onSessionDelete('elsewhere')
        before._onAgentDelete('elsewhere')
        before._realtimeDeleteSpace('elsewhere')
        expect(useBoardStore.getState()).toBe(before)
    })

    it('does not bring back a Box deleted while the board was being read', async () => {
        loaded([], [spaceRow('s1', 0, 7), spaceRow('gone', 9, 16)])
        db.rows = { agents: [], spaces: [spaceRow('s1', 0, 7), spaceRow('gone', 9, 16)], space_members: [] }
        db.onRead = table => {
            if (table === 'spaces') useBoardStore.getState()._realtimeDeleteSpace('gone')
        }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().spaces.map(s => s.id)).toEqual(['s1'])
    })

    it('keeps a rename that arrived while the board was being read', async () => {
        loaded([agentRow('scout', 's1', 1)], [spaceRow('s1', 0, 7)])
        db.rows = { agents: [agentRow('scout', 's1', 1)], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        db.onRead = table => {
            if (table === 'agents') useBoardStore.getState()._onAgentUpdate(agentFromRow(agentRow('scout', 's1', 1, { name: 'Scout II' })))
        }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents.map(a => a.name)).toEqual(['Scout II'])
    })

    it('turns off the first coworker loader when it catches up the first Box', async () => {
        loaded([], [])
        useBoardStore.setState({ startingFirstAgent: true })
        db.rows = { agents: [], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().startingFirstAgent).toBe(false)
    })

    it('adds a Box created while Realtime was down and drops one deleted, without reframing', async () => {
        loaded([], [spaceRow('s1', 0, 7), spaceRow('gone', 9, 16)])
        useBoardStore.setState({ recenterSignal: 3 })
        db.rows = { agents: [], spaces: [spaceRow('s1', 0, 7), spaceRow('missed', 18, 25)], space_members: [{ space_id: 'missed', user_id: 'member', access: 'manage' }] }
        await useBoardStore.getState().reconcileBoard(7)
        const state = useBoardStore.getState()
        expect(state.spaces.map(s => s.id)).toEqual(['s1', 'missed'])
        expect(state.spaceGrants).toEqual([{ space_id: 'missed', user_id: 'member', access: 'manage' }])
        expect(state.recenterSignal).toBe(3)
    })

    it('changes nothing when the database says what the board already shows', async () => {
        loaded([agentRow('scout', 's1', 1)], [spaceRow('s1', 0, 7)])
        db.rows = { agents: [agentRow('scout', 's1', 1)], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        const { agents, spaces } = useBoardStore.getState()
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents).toBe(agents)
        expect(useBoardStore.getState().spaces).toBe(spaces)
    })

    it('reads once for two resyncs at the same time', async () => {
        loaded([], [])
        db.rows = { agents: [], spaces: [], space_members: [] }
        await Promise.all([useBoardStore.getState().reconcileBoard(7), useBoardStore.getState().reconcileBoard(7)])
        expect(db.fake.chainsOn('agents')).toHaveLength(1)
    })

    it('leaves a board that switched to another workspace during the read alone', async () => {
        loaded([agentRow('elsewhere', 's8', 1, { workspace_id: 8 })], [])
        db.rows = { agents: [agentRow('missed', 's1', 3)], spaces: [spaceRow('s1', 0, 7)], space_members: [] }
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['elsewhere'])
        expect(useBoardStore.getState().spaces).toEqual([])
    })

    it('keeps the board as it is when the read fails', async () => {
        loaded([agentRow('scout', 's1', 1)], [spaceRow('s1', 0, 7)])
        db.refusing.add('agents')
        await useBoardStore.getState().reconcileBoard(7)
        expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['scout'])
    })
})

describe('dropSpaces', () => {
    it('drops the Box with its coworkers and closes the panel open on one of them', () => {
        useBoardStore.setState({ spaces: [space('gone', 0, 7), space('kept', 9, 16)], agents: [agent('scout', 'gone', 1, 1), agent('writer', 'kept', 10, 1)], selectedAgentId: 'scout' })
        expect(useBoardStore.getState().dropSpaces(['gone'])).toBe(true)
        expect(useBoardStore.getState()).toMatchObject({ selectedAgentId: null })
        expect(useBoardStore.getState().spaces.map(s => s.id)).toEqual(['kept'])
        expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['writer'])
    })

    it('answers false for a Box the board does not hold', () => {
        useBoardStore.setState({ spaces: [space('kept', 9, 16)] })
        expect(useBoardStore.getState().dropSpaces(['unknown'])).toBe(false)
    })
})

describe('reset', () => {
    it('empties every slice of the board, and keeps the camera counters and the creation frame', () => {
        useBoardStore.setState({
            agents: [agent('a1', 's1', 1, 1)],
            spaces: [space('s1', 0, 9)],
            hydrated: true,
            selectedAgentId: 'a1',
            selectedSpaceId: 's1',
            startingFirstAgent: true,
            _movingSpaceId: 's1',
            recenterSignal: 3,
            cameraFocus: { agentId: 'a1', nonce: 2 },
            creationFrame: 'list',
        })
        beginTemplate()

        useBoardStore.getState().reset()

        const state = useBoardStore.getState()
        expect(state).toMatchObject({ agents: [], spaces: [], hydrated: false, selectedAgentId: null, selectedSpaceId: null, placement: null, startingFirstAgent: false, _movingSpaceId: null })
        expect(state).toMatchObject({ recenterSignal: 3, cameraFocus: { agentId: 'a1', nonce: 2 }, creationFrame: 'list' })
    })
})
