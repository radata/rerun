import { workspaceActor } from '@/app/api/_auth/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { patchAgent } from '@/lib/engine/client'

import { AppError } from '@/lib/i18n/action-error'

import { fakeSupabase } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'

import { createAgent, readAgentLook, renameAgent, setAgentLook, setAgentPicture } from './agent.service'
import { libraryImageOf } from './coworker-picture.service'
import { resolveAgentTarget } from './chat.service'
import { dispatchAccountTool } from './mcp-account.service'

vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/app/api/_auth/access', async importOriginal => ({
    ...(await importOriginal<typeof import('@/app/api/_auth/access')>()),
    agentRowIdOfAnyId: async (agentId: string) => agentId,
    assertAgentInWorkspace: async (agentId: string) => ({ id: `row-${agentId}`, workspace_id: 7, kind: agentId === 'chief' ? 'foreman' : 'coworker', space_id: null, engine_agent_id: 'engine-agent' }),
}))
vi.mock('@/lib/engine/client')
vi.mock('@/lib/triggers/webhook', () => ({ MAX_TRIGGER_BODY_BYTES: 1, triggerWebhookUrl: vi.fn(async () => 'https://hook') }))
vi.mock('./chat.service', () => ({ ensureSessionRow: vi.fn(), resolveAgentTarget: vi.fn() }))
vi.mock('./workspace-engine.service', async () => ({ ...(await import('@/app/api/_services/no-engine-error')), getWorkspaceConnection: vi.fn() }))
vi.mock('./agent.service', () => ({ changeAgentHandle: vi.fn(), createAgent: vi.fn(), deleteAgent: vi.fn(), moveAgentToBox: vi.fn(), readAgentLook: vi.fn(), renameAgent: vi.fn(), setAgentLook: vi.fn(), setAgentPicture: vi.fn() }))
vi.mock('./coworker-picture.service', () => ({ libraryImageOf: vi.fn() }))
vi.mock('./agent-setup.service', () => ({ installServiceSlugs: vi.fn() }))
vi.mock('./services.service', () => ({ listCatalogServices: vi.fn(), listInstalledServices: vi.fn(), searchCatalogServices: vi.fn(), uninstallService: vi.fn() }))
vi.mock('./mcp-knowledge.service', () => ({ dispatchKnowledgeTool: vi.fn() }))
vi.mock('@/lib/foreman/member-turn', () => ({ sendForemanTurnAsMember: vi.fn() }))
vi.mock('@/lib/foreman/box-tools', () => ({ dispatchBoxTool: vi.fn() }))

const ACTOR = workspaceActor(7)
const LOOK = { eyes: 'googly', mouth: 'smile', color: '#7a2cf5' }

describe('update_agent, the look of a coworker', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(resolveAgentTarget).mockResolvedValue({ conn: { baseUrl: 'http://engine', apiKey: null }, engineAgentId: 'engine-agent' })
    })

    it('dresses it, and gives it back its own look on null, without touching the engine', async () => {
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: LOOK })).resolves.toMatchObject({ updated: ['look'] })
        await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: null })

        expect(vi.mocked(setAgentLook).mock.calls).toEqual([
            ['agent-own', LOOK],
            ['agent-own', null],
        ])
        expect(patchAgent).not.toHaveBeenCalled()
    })

    it('dresses it in a material', async () => {
        await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, material: 'chrome' } })

        expect(setAgentLook).toHaveBeenCalledWith('agent-own', { ...LOOK, material: 'chrome' })
    })

    it('dresses it in a colour picked freely, kept in lower case', async () => {
        await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, color: '#FF7A00' } })

        expect(setAgentLook).toHaveBeenCalledWith('agent-own', { ...LOOK, color: '#ff7a00' })
    })

    it('refuses a colour that is not a hex, or a part it cannot wear, before changing anything', async () => {
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', name: 'Renamed', look: { ...LOOK, color: 'orange' } })).rejects.toThrow(/color a #rrggbb hex/)
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, eyes: 'laser' } })).rejects.toThrow(/eyes one of/)
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, material: 'velvet' } })).rejects.toThrow(/material one of/)

        expect(renameAgent).not.toHaveBeenCalled()
        expect(setAgentLook).not.toHaveBeenCalled()
    })

    it.each([
        ['an icon', { kind: 'icon', icon: 'ChartBarTrendUp' }],
        ['an emoji', { kind: 'emoji', emoji: '🦊' }],
        ['a picture', { kind: 'image', src: 'data:image/png;base64,iVBORw0KGgo=' }],
    ])('prints %s on it', async (_, sticker) => {
        await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker } })

        expect(setAgentLook).toHaveBeenCalledWith('agent-own', { ...LOOK, sticker })
    })

    it('refuses a sticker it cannot print', async () => {
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker: { kind: 'emoji', emoji: 'hi' } } })).rejects.toThrow(/sticker left out/)
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker: { kind: 'emoji', emoji: '🦊 hello world' } } })).rejects.toThrow(/sticker left out/)
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker: { kind: 'image', src: 'data:image/svg+xml;base64,PHN2Zz4=' } } })).rejects.toThrow(/sticker left out/)
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker: { kind: 'icon', icon: '../evil' } } })).rejects.toThrow(/sticker left out/)

        expect(setAgentLook).not.toHaveBeenCalled()
    })

    describe('the sticker it already wears', () => {
        const WORN = { kind: 'image', src: 'data:image/png;base64,iVBORw0KGgo=' } as const
        beforeEach(() => {
            vi.mocked(readAgentLook).mockResolvedValue({ ...LOOK, eyes: 'googly', mouth: 'smile', sticker: WORN })
        })

        it('keeps it when the look leaves the sticker out, or names the picture list_agents shows', async () => {
            await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, color: '#00b862' } })
            await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker: { kind: 'image' } } })

            expect(vi.mocked(setAgentLook).mock.calls).toEqual([
                ['agent-own', { ...LOOK, color: '#00b862', sticker: WORN }],
                ['agent-own', { ...LOOK, sticker: WORN }],
            ])
        })

        it('takes it off on null, and replaces it with the one sent', async () => {
            await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker: null } })
            await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', look: { ...LOOK, sticker: { kind: 'emoji', emoji: '🦊' } } })

            expect(vi.mocked(setAgentLook).mock.calls).toEqual([
                ['agent-own', LOOK],
                ['agent-own', { ...LOOK, sticker: { kind: 'emoji', emoji: '🦊' } }],
            ])
            expect(readAgentLook).not.toHaveBeenCalled()
        })
    })

    it('leaves the look alone when it is not named', async () => {
        await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', name: 'Renamed' })

        expect(setAgentLook).not.toHaveBeenCalled()
    })
})

describe('update_agent, the picture of a coworker of a white label workspace', () => {
    const TEAL = { id: 'base-contrast-teal', url: '/coworker-images/contrast/teal.webp' }

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(resolveAgentTarget).mockResolvedValue({ conn: { baseUrl: 'http://engine', apiKey: null }, engineAgentId: 'engine-agent' })
    })

    it('puts on an image of the library, and takes it back to its initials on null', async () => {
        vi.mocked(libraryImageOf).mockResolvedValue(TEAL)
        await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', imageId: TEAL.id })
        await dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', imageId: null })

        expect(libraryImageOf).toHaveBeenCalledWith(7, TEAL.id)
        expect(vi.mocked(setAgentPicture).mock.calls).toEqual([
            ['row-agent-own', { image: TEAL }],
            ['row-agent-own', { image: null }],
        ])
    })

    it('refuses an image the library does not hold before changing anything', async () => {
        vi.mocked(libraryImageOf).mockRejectedValue(new AppError('coworkerImageNotFound'))
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'agent-own', name: 'Renamed', imageId: 'gone' })).rejects.toThrow(/no longer in the library/)

        expect(renameAgent).not.toHaveBeenCalled()
        expect(setAgentPicture).not.toHaveBeenCalled()
    })

    it('leaves the Chief of Staff’s picture to its agency', async () => {
        await expect(dispatchAccountTool(ACTOR, 'update_agent', { agentId: 'chief', imageId: TEAL.id })).rejects.toThrow(/white label/)
        expect(setAgentPicture).not.toHaveBeenCalled()
    })
})

describe('create_agent, the picture of the new coworker', () => {
    const TEAL = { id: 'base-contrast-teal', url: '/coworker-images/contrast/teal.webp' }

    beforeEach(() => {
        vi.clearAllMocks()
        withServiceRole(fakeSupabase(table => (table === 'spaces' ? { data: [{ id: 'box-own', name: 'Sales' }] } : undefined)))
        vi.mocked(createAgent).mockResolvedValue({ id: 'agent-new', name: 'Scout', handle: 'scout', disabled_at: null } as never)
    })

    // A strict model (OpenAI) has to fill every property, and its only "no image" is "" (RER-968).
    it('creates it when a strict model sends imageId as an empty string', async () => {
        vi.mocked(libraryImageOf).mockRejectedValue(new AppError('coworkerImagesWhiteLabelOnly'))

        await expect(dispatchAccountTool(ACTOR, 'create_agent', { name: 'Scout', spaceId: 'box-own', imageId: '' })).resolves.toMatchObject({ agentId: 'agent-new' })

        expect(libraryImageOf).not.toHaveBeenCalled()
        expect(setAgentPicture).not.toHaveBeenCalled()
    })

    it('dresses it in an image of the library', async () => {
        vi.mocked(libraryImageOf).mockResolvedValue(TEAL)

        await dispatchAccountTool(ACTOR, 'create_agent', { name: 'Scout', spaceId: 'box-own', imageId: TEAL.id })

        expect(libraryImageOf).toHaveBeenCalledWith(7, TEAL.id)
        expect(setAgentPicture).toHaveBeenCalledWith('agent-new', { image: TEAL })
    })
})
