// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { actions, ADMIN, agent, beginTemplate, db, MEMBER, resetBoard, space } from './board-store.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { UNPLACED_COL } from '@/lib/board/iso'
import { toast } from 'sonner'
import { type PlacementQueue, placementLabel, useBoardStore } from '../board.store'

beforeEach(resetBoard)

describe('placementLabel', () => {
    const queue = (labels: string[], placed: number): PlacementQueue => ({ source: { kind: 'template', slug: 's', title: 't' }, labels, placed: Array.from({ length: placed }, () => ({ col: 0, row: 0 })), spaceId: null, installing: false })

    it('names the next tile to place', () => {
        expect(placementLabel(queue(['A', 'B'], 0))).toBe('A')
        expect(placementLabel(queue(['A', 'B'], 1))).toBe('B')
    })

    it('keeps the last name once every tile is placed, and is empty without labels', () => {
        expect(placementLabel(queue(['A', 'B'], 2))).toBe('B')
        expect(placementLabel(queue([], 0))).toBe('')
    })
})

describe('pushPlacement', () => {
    it('does nothing without a placement in progress', () => {
        expect(useBoardStore.getState().pushPlacement({ col: 0, row: 0 }, 's1')).toBeNull()
    })

    it('queues each drop and reports done on the last one, locking the queue while it installs', () => {
        beginTemplate(['Scout', 'Writer'])
        const store = useBoardStore.getState()
        expect(store.pushPlacement({ col: 0, row: 0 }, 's1')).toEqual({ positions: [{ col: 0, row: 0 }], done: false })
        expect(store.pushPlacement({ col: 2, row: 0 }, 's1')).toEqual({ positions: [{ col: 0, row: 0 }, { col: 2, row: 0 }], done: true })
        expect(useBoardStore.getState().placement).toMatchObject({ installing: true, spaceId: 's1' })
        expect(store.pushPlacement({ col: 4, row: 0 }, 's1')).toBeNull()
        expect(useBoardStore.getState().placement?.placed).toHaveLength(2)
    })

    it('keeps a template inside the space of its first drop', () => {
        beginTemplate()
        const store = useBoardStore.getState()
        store.pushPlacement({ col: 0, row: 0 }, 's1')
        expect(store.pushPlacement({ col: 20, row: 0 }, 's2')).toBeNull()
        expect(useBoardStore.getState().placement?.placed).toHaveLength(1)
    })

    it('accepts a drop with no space, as on the onboarding placeholder, without losing the locked one', () => {
        beginTemplate()
        const store = useBoardStore.getState()
        store.pushPlacement({ col: 0, row: 0 }, 's1')
        expect(store.pushPlacement({ col: 2, row: 0 }, null)).toMatchObject({ done: false })
        expect(useBoardStore.getState().placement?.spaceId).toBe('s1')
    })

    it('is done on the first drop of a single agent', () => {
        useBoardStore.getState().beginAgentPlacement({ name: 'Scout', serviceSlugs: [] })
        expect(useBoardStore.getState().pushPlacement({ col: 0, row: 0 }, null)).toMatchObject({ done: true })
    })
})

describe('beginning a placement', () => {
    it('clears the selection and names a duplicate as a copy', () => {
        useBoardStore.setState({ selectedAgentId: 'a1', selectedSpaceId: 's1' })
        useBoardStore.getState().beginAgentDuplicatePlacement({ agentId: 'a1', agentName: 'Scout' })
        const state = useBoardStore.getState()
        expect(state).toMatchObject({ selectedAgentId: null, selectedSpaceId: null })
        expect(state.placement?.labels).toHaveLength(1)
        expect(state.placement?.labels[0]).not.toBe('Scout')
    })
})

describe('confirmPlacement', () => {
    it('ignores a drop outside every space', () => {
        useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
        beginTemplate(['Scout'])
        useBoardStore.getState().confirmPlacement({ col: 30, row: 0 }, ADMIN)
        expect(useBoardStore.getState().placement?.placed).toEqual([])
    })

    it('installs the template in the space under the last tile, then clears the queue', async () => {
        actions.installTemplateAction.mockResolvedValue({ ok: true, imported: 2, failed: [], agentIds: [] })
        useBoardStore.setState({ spaces: [space('s1', 0, 9), space('s2', 10, 19)] })
        beginTemplate(['Scout', 'Writer'])
        useBoardStore.getState().confirmPlacement({ col: 0, row: 0 }, ADMIN)
        expect(actions.installTemplateAction).not.toHaveBeenCalled()
        useBoardStore.getState().confirmPlacement({ col: 3, row: 0 }, ADMIN)
        await vi.waitFor(() => expect(useBoardStore.getState().placement).toBeNull())
        expect(actions.installTemplateAction).toHaveBeenCalledWith({ slug: 'crm-kit', spaceId: 's1', positions: [{ col: 0, row: 0 }, { col: 3, row: 0 }] })
    })

    it('creates a described agent with its apps in the space under the tile', async () => {
        actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
        useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
        useBoardStore.getState().beginAgentPlacement({ name: 'Reply Sorter', serviceSlugs: ['lemlist', 'slack'], kickoff: 'Sort every Lemlist reply' })
        useBoardStore.getState().confirmPlacement({ col: 2, row: 1 }, ADMIN)
        await vi.waitFor(() => expect(useBoardStore.getState().placement).toBeNull())
        expect(actions.createAgentWithSetupAction).toHaveBeenCalledWith(expect.objectContaining({ name: 'Reply Sorter', serviceSlugs: ['lemlist', 'slack'], spaceId: 's1', col: 2, row: 1 }))
        expect(useBoardStore.getState().selectedAgentId).toBe('a1')
    })

    it('creates a described agent on the model picked beside Create', async () => {
        actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
        useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
        const model = { connectionId: 'claude', model: 'claude-opus-5-5', effort: 'high' } as const
        useBoardStore.getState().beginAgentPlacement({ name: 'Call Booker', serviceSlugs: [], kickoff: 'Book a call', model })
        useBoardStore.getState().confirmPlacement({ col: 2, row: 1 }, ADMIN)
        await vi.waitFor(() => expect(useBoardStore.getState().placement).toBeNull())
        expect(actions.createAgentWithSetupAction).toHaveBeenCalledWith(expect.objectContaining({ name: 'Call Booker', spaceId: 's1', model }))
    })

    it('says why when the creation of a described agent is refused', async () => {
        actions.createAgentWithSetupAction.mockResolvedValue({ ok: false, error: 'Box not found' })
        useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
        useBoardStore.getState().beginAgentPlacement({ name: 'Tool Developer', serviceSlugs: [], kickoff: 'Build calculators' })
        useBoardStore.getState().confirmPlacement({ col: 2, row: 1 }, ADMIN)
        await vi.waitFor(() => expect(useBoardStore.getState().placement).toBeNull())
        expect(toast.error).toHaveBeenCalledWith(expect.objectContaining({ props: { id: 'builder.boardToasts.addFailed' } }), { description: expect.objectContaining({ props: { refusal: { ok: false, error: 'Box not found' } } }) })
        expect(useBoardStore.getState().selectedAgentId).toBeNull()
    })

    it('says it when the creation of a described agent throws', async () => {
        actions.createAgentWithSetupAction.mockRejectedValue(new Error('engine down'))
        useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
        useBoardStore.getState().beginAgentPlacement({ name: 'Tool Developer', serviceSlugs: [], kickoff: 'Build calculators' })
        useBoardStore.getState().confirmPlacement({ col: 2, row: 1 }, ADMIN)
        await vi.waitFor(() => expect(useBoardStore.getState().placement).toBeNull())
        expect(toast.error).toHaveBeenCalledWith(expect.objectContaining({ props: { id: 'builder.boardToasts.addFailed' } }), { description: expect.objectContaining({ props: { id: 'builder.boardToasts.checkConnection' } }) })
    })

    it('clears the queue even when the install throws', async () => {
        actions.installTemplateAction.mockRejectedValue(new Error('timeout'))
        useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
        beginTemplate(['Scout'])
        useBoardStore.getState().confirmPlacement({ col: 0, row: 0 }, ADMIN)
        await vi.waitFor(() => expect(useBoardStore.getState().placement).toBeNull())
    })
})

describe('cancelPlacement', () => {
    it('throws the whole queue away, nothing having been created', () => {
        beginTemplate()
        useBoardStore.getState().pushPlacement({ col: 0, row: 0 }, 's1')
        useBoardStore.getState().cancelPlacement()
        expect(useBoardStore.getState().placement).toBeNull()
        expect(actions.installTemplateAction).not.toHaveBeenCalled()
    })

    it('leaves an unplaced coworker picked from the toolbar in place, without deleting it', () => {
        useBoardStore.setState({ spaces: [space('s1', 0, 7)], agents: [agent('waiting', 's1', UNPLACED_COL, UNPLACED_COL)], placingAgentId: 'waiting' })

        useBoardStore.getState().cancelPlacement()

        expect(useBoardStore.getState().placingAgentId).toBeNull()
        expect(useBoardStore.getState().agents.map(a => a.id)).toEqual(['waiting'])
        expect(db.fake.chainsOn('agents')).toEqual([])
    })
})

describe('requestCreation', () => {
    const scratch = { kind: 'scratch' as const, draft: { name: 'Scout', serviceSlugs: ['slack'], kickoff: 'Find leads' } }

    it('queues a placement on the grid in the 3D view, creating nothing yet', () => {
        useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
        useBoardStore.getState().requestCreation(scratch, ADMIN)
        expect(useBoardStore.getState().placement).toMatchObject({ source: { kind: 'scratch' }, labels: ['Scout'] })
        expect(actions.createAgentWithSetupAction).not.toHaveBeenCalled()
    })

    describe('in the Simple view', () => {
        beforeEach(() => useBoardStore.getState().setCreationFrame('list'))

        it('creates straight into the only Box, the server choosing the spot, and opens the coworker', async () => {
            actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
            useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
            useBoardStore.getState().requestCreation(scratch, ADMIN)
            await vi.waitFor(() => expect(useBoardStore.getState().selectedAgentId).toBe('a1'))
            expect(actions.createAgentWithSetupAction).toHaveBeenCalledWith(expect.objectContaining({ name: 'Scout', spaceId: 's1', col: undefined, row: undefined }))
            expect(useBoardStore.getState().placement).toBeNull()
        })

        it('asks which Box when there are several, and creates in the one picked', async () => {
            actions.installTemplateAction.mockResolvedValue({ ok: true, imported: 2, failed: [], agentIds: [] })
            useBoardStore.setState({ spaces: [space('s1', 0, 9), space('s2', 10, 19)] })
            const template = { kind: 'template' as const, slug: 'crm-kit', title: 'CRM kit', agentNames: ['Scout', 'Writer'] }
            useBoardStore.getState().requestCreation(template, ADMIN)
            expect(useBoardStore.getState().boxChoice).toEqual(template)
            expect(actions.installTemplateAction).not.toHaveBeenCalled()

            useBoardStore.getState().chooseBox('s2', ADMIN)
            expect(useBoardStore.getState().boxChoice).toBeNull()
            await vi.waitFor(() => expect(actions.installTemplateAction).toHaveBeenCalledWith({ slug: 'crm-kit', spaceId: 's2', positions: undefined, again: undefined }))
        })

        it('creates nothing when the choice is dismissed', () => {
            useBoardStore.setState({ spaces: [space('s1', 0, 9), space('s2', 10, 19)] })
            useBoardStore.getState().requestCreation(scratch, ADMIN)
            useBoardStore.getState().chooseBox(null, ADMIN)
            expect(useBoardStore.getState().boxChoice).toBeNull()
            expect(actions.createAgentWithSetupAction).not.toHaveBeenCalled()
        })

        it('sends a coworker asked from a Box to it, and a copy to its original\'s Box', async () => {
            actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
            actions.duplicateAgentAction.mockResolvedValue({ ok: true, agentId: 'a2', agentName: 'Scout (copy)', inactive: false, schedules: [], triggers: [] })
            useBoardStore.setState({ spaces: [space('s1', 0, 9), space('s2', 10, 19)] })
            useBoardStore.getState().requestCreation({ ...scratch, spaceId: 's2' }, ADMIN)
            useBoardStore.getState().requestCreation({ kind: 'duplicate', agentId: 'scout', agentName: 'Scout', spaceId: 's1' }, ADMIN)
            expect(useBoardStore.getState().boxChoice).toBeNull()
            await vi.waitFor(() => expect(actions.duplicateAgentAction).toHaveBeenCalledWith({ agentId: 'scout', spaceId: 's1', position: undefined }))
            expect(actions.createAgentWithSetupAction).toHaveBeenCalledWith(expect.objectContaining({ spaceId: 's2' }))
        })

        it('counts only the Boxes a member manages, and refuses when there is none', async () => {
            actions.installSharedAgentAction.mockResolvedValue({ ok: true, agentId: 'a3', inactive: false })
            useBoardStore.setState({ spaces: [space('used', 0, 7), space('managed', 9, 16)], spaceGrants: [{ space_id: 'managed', user_id: 'member', access: 'manage' }] })
            useBoardStore.getState().requestCreation({ kind: 'share', token: 'tok', agentName: 'Scout' }, MEMBER)
            await vi.waitFor(() => expect(actions.installSharedAgentAction).toHaveBeenCalledWith({ token: 'tok', spaceId: 'managed', position: undefined }))

            useBoardStore.setState({ spaceGrants: [] })
            useBoardStore.getState().requestCreation({ kind: 'share', token: 'tok', agentName: 'Scout' }, { ...MEMBER, boxScope: 'assigned' })
            expect(toast.error).toHaveBeenCalled()
            expect(actions.installSharedAgentAction).toHaveBeenCalledTimes(1)
        })

        it('draws the first Box on the grid when the workspace has none yet', () => {
            useBoardStore.setState({ spaces: [] })
            useBoardStore.getState().requestCreation(scratch, ADMIN)
            expect(useBoardStore.getState().placement).toMatchObject({ source: { kind: 'scratch' }, labels: ['Scout'] })
            expect(actions.createAgentWithSetupAction).not.toHaveBeenCalled()
        })

        it('refuses a Box the caller only uses, even when asked for it', () => {
            useBoardStore.setState({ spaces: [space('used', 0, 7)] })
            useBoardStore.getState().requestCreation({ ...scratch, spaceId: 'used' }, MEMBER)
            expect(actions.createAgentWithSetupAction).not.toHaveBeenCalled()
        })
    })

    describe('in a workspace without a board', () => {
        beforeEach(() => useBoardStore.getState().setCreationFrame({ boxesOnly: 7 }))

        it('has the server make the first Box, then creates in it, never touching the grid', async () => {
            const { claimSpaceAction } = await import('@/app/api/_actions/space.actions')
            vi.mocked(claimSpaceAction).mockResolvedValue({ ok: true, spaceId: 'first', colStart: 0, rowStart: 0 })
            actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
            useBoardStore.setState({ spaces: [] })
            useBoardStore.getState().requestCreation(scratch, ADMIN)
            expect(useBoardStore.getState().placement).toBeNull()
            await vi.waitFor(() => expect(useBoardStore.getState().selectedAgentId).toBe('a1'))
            expect(claimSpaceAction).toHaveBeenCalledWith({ workspaceId: 7 })
            expect(actions.createAgentWithSetupAction).toHaveBeenCalledWith(expect.objectContaining({ name: 'Scout', workspaceId: 7, spaceId: 'first', col: undefined, row: undefined }))
        })

        it('claims one Box for two creations asked together', async () => {
            const { claimSpaceAction } = await import('@/app/api/_actions/space.actions')
            vi.mocked(claimSpaceAction).mockResolvedValue({ ok: true, spaceId: 'first', colStart: 0, rowStart: 0 })
            actions.installTemplateAction.mockResolvedValue({ ok: true, imported: 1, failed: [], agentIds: [] })
            actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
            useBoardStore.setState({ spaces: [] })
            useBoardStore.getState().requestCreation(scratch, ADMIN)
            useBoardStore.getState().requestCreation({ kind: 'template', slug: 'crm-kit', title: 'CRM kit', agentNames: ['Scout'] }, ADMIN)
            await vi.waitFor(() => expect(actions.installTemplateAction).toHaveBeenCalledWith(expect.objectContaining({ slug: 'crm-kit', spaceId: 'first' })))
            expect(claimSpaceAction).toHaveBeenCalledTimes(1)
        })

        it('says so and creates nothing when the Box is refused', async () => {
            const { claimSpaceAction } = await import('@/app/api/_actions/space.actions')
            vi.mocked(claimSpaceAction).mockResolvedValue({ ok: false, error: 'No plan' })
            useBoardStore.setState({ spaces: [] })
            useBoardStore.getState().requestCreation(scratch, ADMIN)
            await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
            expect(actions.createAgentWithSetupAction).not.toHaveBeenCalled()
            expect(useBoardStore.getState().placement).toBeNull()
        })

        it('uses the Boxes already there like the Simple view does', async () => {
            const { claimSpaceAction } = await import('@/app/api/_actions/space.actions')
            actions.createAgentWithSetupAction.mockResolvedValue({ ok: true, agentId: 'a1', active: true, checklist: [] })
            useBoardStore.setState({ spaces: [space('s1', 0, 9)] })
            useBoardStore.getState().requestCreation(scratch, ADMIN)
            await vi.waitFor(() => expect(actions.createAgentWithSetupAction).toHaveBeenCalledWith(expect.objectContaining({ spaceId: 's1' })))
            expect(claimSpaceAction).not.toHaveBeenCalled()
        })
    })
})
