// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { ADMIN, agent, db, MEMBER, resetBoard, space } from './board-store.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { UNPLACED_COL } from '@/lib/board/iso'
import { toast } from 'sonner'
import { useBoardStore } from '../board.store'

beforeEach(resetBoard)

describe('moveSpace', () => {
    const MOVED = { col_start: 0, row_start: 20, col_end: 7, row_end: 29 }

    beforeEach(() => {
        useBoardStore.setState({
            spaces: [space('s1', 0, 7), space('s2', 9, 16)],
            agents: [agent('carried', 's1', 1, 1), agent('unplaced', 's1', UNPLACED_COL, 0), agent('neighbour', 's2', 10, 1)],
        })
    })

    const positionOf = (id: string) => useBoardStore.getState().agents.find(a => a.id === id)?.position
    const settled = () => vi.waitFor(() => expect(useBoardStore.getState()._movingSpaceId).toBeNull())

    it('carries the placed agents of the Box by the same step, and writes each of them', async () => {
        useBoardStore.getState().moveSpace('s1', MOVED, ADMIN)

        expect(useBoardStore.getState().spaces.find(s => s.id === 's1')).toMatchObject(MOVED)
        expect(positionOf('carried')).toEqual({ col: 1, row: 21 })
        expect(positionOf('unplaced')).toEqual({ col: UNPLACED_COL, row: 0 })
        expect(positionOf('neighbour')).toEqual({ col: 10, row: 1 })

        await settled()
        expect(db.fake.writes('spaces').map(w => w.payload)).toEqual([MOVED])
        expect(db.fake.writes('agents').map(w => w.payload)).toEqual([{ col: 1, row: 21 }])
        expect(toast.error).not.toHaveBeenCalled()
    })

    it('puts the Box and its agents back, on screen and in the database, when a write is refused', async () => {
        db.refusing.add('agents')
        useBoardStore.getState().moveSpace('s1', MOVED, ADMIN)
        await settled()

        expect(useBoardStore.getState().spaces.find(s => s.id === 's1')).toMatchObject({ col_start: 0, row_start: 0, col_end: 7, row_end: 9 })
        expect(positionOf('carried')).toEqual({ col: 1, row: 1 })
        expect(db.fake.writes('spaces').map(w => w.payload)).toEqual([MOVED, { col_start: 0, row_start: 0, col_end: 7, row_end: 9 }])
        expect(db.fake.writes('agents').map(w => w.payload)).toEqual([{ col: 1, row: 21 }, { col: 1, row: 1 }])
        expect(toast.error).toHaveBeenCalledWith(expect.objectContaining({ props: { id: 'builder.boardToasts.moveBoxFailed' } }), expect.anything())
    })

    it('keeps a carried agent where it was dropped when a realtime update still holds its old place', async () => {
        useBoardStore.getState().moveSpace('s1', MOVED, ADMIN)
        useBoardStore.getState()._onAgentUpdate(agent('carried', 's1', 1, 1))
        useBoardStore.getState()._realtimeUpdateSpace(space('s1', 0, 7))

        expect(positionOf('carried')).toEqual({ col: 1, row: 21 })
        expect(useBoardStore.getState().spaces.find(s => s.id === 's1')).toMatchObject(MOVED)
        await settled()
    })
})

describe('claimSpace', () => {
    it('writes the creator grant of a member before realtime brings it', async () => {
        const { claimSpaceAction } = await import('@/app/api/_actions/space.actions')
        vi.mocked(claimSpaceAction).mockResolvedValue({ ok: true, spaceId: 'mine', colStart: 0, rowStart: 0 })
        useBoardStore.setState({ spaceGrants: [{ space_id: 'other', user_id: 'member', access: 'use' }] })
        await useBoardStore.getState().claimSpace(7, 'Mine', undefined, MEMBER)
        expect(useBoardStore.getState().spaceGrants).toEqual([
            { space_id: 'other', user_id: 'member', access: 'use' },
            { space_id: 'mine', user_id: 'member', access: 'manage' },
        ])
    })

    it('writes nothing for an admin, who manages every Box already', async () => {
        const { claimSpaceAction } = await import('@/app/api/_actions/space.actions')
        vi.mocked(claimSpaceAction).mockResolvedValue({ ok: true, spaceId: 'mine', colStart: 0, rowStart: 0 })
        await useBoardStore.getState().claimSpace(7, 'Mine', undefined, ADMIN)
        expect(useBoardStore.getState().spaceGrants).toEqual([])
    })

    it('throws the refusal and writes no grant', async () => {
        const { claimSpaceAction } = await import('@/app/api/_actions/space.actions')
        vi.mocked(claimSpaceAction).mockResolvedValue({ ok: false, error: 'No room' })
        await expect(useBoardStore.getState().claimSpace(7, 'Mine', undefined, MEMBER)).rejects.toThrow('No room')
        expect(useBoardStore.getState().spaceGrants).toEqual([])
    })
})
