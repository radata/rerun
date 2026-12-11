// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { CURRENT_IOS, OLD_IOS, SCOUT, connections, engine, resetCoworkerContract, restoreCoworkerContract, scoutDetail, state } from './coworker-contract.harness'
import { agentDetailSchema, agentModelsSchema, connectionsListSchema, mobileApi } from '@rerun/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { CONTRACT_WORKSPACE, callRoute, contractContext, expectContract } from '@/test/mobile-contract'
import { shippedIosAgentModelsSchema } from '@/test/shipped-ios'
import type { FakeSupabase } from '@/test/supabase-fake'

describe('a coworker in the mobile app', () => {
    beforeEach(resetCoworkerContract)
    afterEach(restoreCoworkerContract)

    describe('its model', () => {
        it('offers every connection of the machine to a build that knows them', async () => {
            const { GET } = await import('@/app/api/v1/agents/[id]/models/route')
            const models = (await expectContract(mobileApi.getAgentModels, await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: CURRENT_IOS }))) as z.infer<typeof agentModelsSchema>
            expect(models.groups.map(group => [group.connectionId, group.provider])).toEqual([
                ['rerun', 'rerun'],
                ['cnx-oc', 'opencode'],
            ])
            expect(models).toMatchObject({ pinned: { connectionId: 'cnx-oc', model: 'go/glm-5.3' }, resolved: { connectionId: 'cnx-oc', model: 'go/glm-5.3' }, boxDefault: { connectionId: 'cnx-oc', model: 'go/deepseek-v4-pro' } })
        })

        it("says which backup chain it follows, its own or the workspace's (RER-747)", async () => {
            const { GET } = await import('@/app/api/v1/agents/[id]/models/route')
            const backups = async () => ((await expectContract(mobileApi.getAgentModels, await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: CURRENT_IOS }))) as z.infer<typeof agentModelsSchema>).backups
            expect(await backups()).toEqual({ own: false, chain: [], rerunCredit: false })
            vi.mocked(engine.getAgent).mockResolvedValueOnce({ ...scoutDetail, config: { ...scoutDetail.config, backups: [{ connectionId: 'cnx-oc', model: 'go/deepseek-v4-pro' }] } })
            expect(await backups()).toEqual({ own: true, chain: [{ connectionId: 'cnx-oc', model: 'go/deepseek-v4-pro' }], rerunCredit: false })
        })

        it('says which models the caller keeps at the top of the picker, a pin of a connection gone since included', async () => {
            const { GET } = await import('@/app/api/v1/agents/[id]/models/route')
            const models = (await expectContract(mobileApi.getAgentModels, await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: CURRENT_IOS }))) as z.infer<typeof agentModelsSchema>
            expect(models.pinnedToTop).toEqual([{ connectionId: 'rerun', model: 'rerun-fast' }, { connectionId: 'cnx-gone', model: 'gpt-5' }])
            const res = await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: OLD_IOS })
            expect(shippedIosAgentModelsSchema.safeParse(await res.json()).success).toBe(true)
        })

        it('shows how much of each subscription and of the Rerun credit of the month is used, and when it resets', async () => {
            const inTwoHours = new Date(Date.now() + 2 * 3_600_000).toISOString()
            const windows = [
                { kind: 'session', label: null, usedPercent: 42, resetsAt: inTwoHours },
                { kind: 'weekly', label: null, usedPercent: 68, resetsAt: null },
            ]
            const planLimits = { windows, capturedAt: new Date().toISOString() }
            const withUsage = connectionsListSchema.parse({ ...connections, connections: connections.connections.map(connection => (connection.id === 'cnx-oc' ? { ...connection, planLimits } : connection)) })
            engine.listConnections.mockResolvedValue(withUsage)
            state.ctx = contractContext(state.db as FakeSupabase, { workspace: { ...CONTRACT_WORKSPACE, rerun_budget_micros: 10_000_000, rerun_used_micros: 2_300_000 } })
            const { GET } = await import('@/app/api/v1/agents/[id]/models/route')
            const models = (await expectContract(mobileApi.getAgentModels, await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: CURRENT_IOS }))) as z.infer<typeof agentModelsSchema>
            expect(models.groups.map(group => group.planWindows)).toEqual([
                [{ name: 'Monthly credit', usedPercent: 23, reset: 'resets Dec 19' }],
                [
                    { name: '5-hour', usedPercent: 42, reset: expect.stringMatching(/^resets in /), kind: 'session' },
                    { name: 'Weekly', usedPercent: 68, reset: null, kind: 'weekly' },
                ],
            ])
            const shipped = await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: OLD_IOS })
            expect(shippedIosAgentModelsSchema.safeParse(await shipped.json()).success).toBe(true)
        })

        it('shows no gauge for a paused credit nor for a plan not read yet', async () => {
            state.ctx = contractContext(state.db as FakeSupabase, { workspace: { ...CONTRACT_WORKSPACE, rerun_budget_micros: 10_000_000, rerun_credit_paused_at: '2026-11-20T09:00:00.000Z' } })
            const { GET } = await import('@/app/api/v1/agents/[id]/models/route')
            const models = (await expectContract(mobileApi.getAgentModels, await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: CURRENT_IOS }))) as z.infer<typeof agentModelsSchema>
            expect(models.groups.map(group => group.planWindows)).toEqual([[], []])
        })

        it('leaves out a provider an older iOS build does not know, so that build still reads the picker', async () => {
            const { GET } = await import('@/app/api/v1/agents/[id]/models/route')
            const res = await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: OLD_IOS })
            const shipped = shippedIosAgentModelsSchema.parse(await res.clone().json())
            await expectContract(mobileApi.getAgentModels, res)
            expect(shipped.groups.map(group => group.connectionId)).toEqual(['rerun'])
        })

        it('reads the reasoning effort pinned with the model, and an older build still reads the picker', async () => {
            engine.getAgent.mockResolvedValue(agentDetailSchema.parse({ ...scoutDetail, config: { ...scoutDetail.config, effort: 'medium' } }))
            const { GET } = await import('@/app/api/v1/agents/[id]/models/route')
            const models = (await expectContract(mobileApi.getAgentModels, await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: CURRENT_IOS }))) as z.infer<typeof agentModelsSchema>
            expect(models.pinned).toEqual({ connectionId: 'cnx-oc', model: 'go/glm-5.3', effort: 'medium' })
            const res = await callRoute(GET, mobileApi.getAgentModels, { params: { id: SCOUT }, client: OLD_IOS })
            expect(shippedIosAgentModelsSchema.parse(await res.json()).pinned).toMatchObject({ connectionId: 'cnx-oc', model: 'go/glm-5.3' })
        })

        it('pins a model with the reasoning effort picked for it', async () => {
            const { PUT } = await import('@/app/api/v1/agents/[id]/model/route')
            expect(await expectContract(mobileApi.setAgentModel, await callRoute(PUT, mobileApi.setAgentModel, { params: { id: SCOUT }, body: { connectionId: 'cnx-oc', model: 'go/deepseek-v4-pro', effort: 'high' } }))).toBeUndefined()
            expect(engine.patchAgent).toHaveBeenCalledWith(expect.anything(), 'scout', { connectionId: 'cnx-oc', provider: 'opencode', model: 'go/deepseek-v4-pro', effort: 'high' })
        })

        it('pins a model of a connection of the machine', async () => {
            const { PUT } = await import('@/app/api/v1/agents/[id]/model/route')
            expect(await expectContract(mobileApi.setAgentModel, await callRoute(PUT, mobileApi.setAgentModel, { params: { id: SCOUT }, body: { connectionId: 'cnx-oc', model: 'go/deepseek-v4-pro' } }))).toBeUndefined()
            expect(engine.patchAgent).toHaveBeenCalledWith(expect.anything(), 'scout', { connectionId: 'cnx-oc', provider: 'opencode', model: 'go/deepseek-v4-pro' })
        })

        it('puts it back on the machine default', async () => {
            const { PUT } = await import('@/app/api/v1/agents/[id]/model/route')
            expect(await expectContract(mobileApi.setAgentModel, await callRoute(PUT, mobileApi.setAgentModel, { params: { id: SCOUT }, body: { connectionId: null, model: null } }))).toBeUndefined()
            expect(engine.patchAgent).toHaveBeenCalledWith(expect.anything(), 'scout', { connectionId: null, provider: null, model: null })
        })

        it('refuses a connection the machine does not have', async () => {
            const { PUT } = await import('@/app/api/v1/agents/[id]/model/route')
            const res = await callRoute(PUT, mobileApi.setAgentModel, { params: { id: SCOUT }, body: { connectionId: 'cnx-gone', model: 'gpt-5' } })
            expect(res.status).toBe(400)
            await expectContract(mobileApi.setAgentModel, res, 400)
        })
    })

    describe('its keys and what it may spend', () => {
        it('lists the names of its keys, never their values', async () => {
            engine.getAgentKeys.mockResolvedValue({ keys: ['PIPEDRIVE_API_TOKEN'], engineKeys: ['RERUN_API_KEY'] })
            const { GET } = await import('@/app/api/v1/agents/[id]/keys/route')
            expect(await expectContract(mobileApi.getAgentKeys, await callRoute(GET, mobileApi.getAgentKeys, { params: { id: SCOUT } }))).toEqual({ keys: ['PIPEDRIVE_API_TOKEN'], engineKeys: ['RERUN_API_KEY'] })
        })

        it('writes and removes keys, and answers the names left', async () => {
            engine.updateAgentKeys.mockResolvedValue(['SIRENE_API_KEY'])
            const { PUT } = await import('@/app/api/v1/agents/[id]/keys/route')
            const res = await callRoute(PUT, mobileApi.updateAgentKeys, { params: { id: SCOUT }, body: { set: { SIRENE_API_KEY: 'sir_live_4f9a' }, remove: ['PIPEDRIVE_API_TOKEN'] } })
            expect(await expectContract(mobileApi.updateAgentKeys, res)).toEqual({ keys: ['SIRENE_API_KEY'] })
            expect(engine.updateAgentKeys).toHaveBeenCalledWith(expect.anything(), 'scout', { set: { SIRENE_API_KEY: 'sir_live_4f9a' }, remove: ['PIPEDRIVE_API_TOKEN'] })
        })

        it('lets it spend on paid data without asking again', async () => {
            const { PUT } = await import('@/app/api/v1/agents/[id]/paid-data/route')
            expect(await expectContract(mobileApi.setPaidDataAlwaysAllow, await callRoute(PUT, mobileApi.setPaidDataAlwaysAllow, { params: { id: SCOUT }, body: { alwaysAllow: true } }))).toBeUndefined()
            expect(engine.patchAgent).toHaveBeenCalledWith(expect.anything(), 'scout', { paidDataAlwaysAllow: true })
        })
    })
})
