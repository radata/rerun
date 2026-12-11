// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { GENERAL, SCOUT, THREAD, engine, resetCoworkerContract, restoreCoworkerContract, routineRuns, state } from './coworker-contract.harness'
import { mobileApi } from '@rerun/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { callRoute, expectContract } from '@/test/mobile-contract'

describe('a coworker in the mobile app', () => {
    beforeEach(resetCoworkerContract)
    afterEach(restoreCoworkerContract)

    it('lists its conversations, one another coworker opened on it included', async () => {
        const { GET } = await import('@/app/api/v1/agents/[id]/conversations/route')
        const conversations = (await expectContract(mobileApi.listAgentConversations, await callRoute(GET, mobileApi.listAgentConversations, { params: { id: SCOUT } }))) as { id: string | null; unseen?: boolean; ask?: string | null; originAgentName: string | null; limitResumesAt?: string | null }[]
        expect(conversations.map(c => ({ id: c.id, unseen: c.unseen, ask: c.ask, originAgentName: c.originAgentName, limitResumesAt: c.limitResumesAt ?? null }))).toEqual([
            { id: THREAD, unseen: false, ask: 'Should I include the bakeries of Villeurbanne?', originAgentName: null, limitResumesAt: null },
            { id: GENERAL, unseen: true, ask: null, originAgentName: null, limitResumesAt: '2026-11-18T11:00:00.000Z' },
            { id: null, unseen: false, ask: null, originAgentName: 'Ledger', limitResumesAt: null },
        ])
    })

    it('lists the threads of its General a page at a time, newest first, General left out', async () => {
        const { GET } = await import('@/app/api/v1/agents/[id]/threads/route')
        expect(await expectContract(mobileApi.listGeneralThreads, await callRoute(GET, mobileApi.listGeneralThreads, { params: { id: SCOUT } }))).toEqual({
            threads: [{ id: THREAD, title: 'Bakeries in Lyon', status: 'awaiting_question', source: 'dashboard', createdAt: '2026-11-18T09:00:00.000Z', updatedAt: '2026-11-18T09:30:00.000Z', originAgentId: null, originAgentName: null, automationName: null, outcome: null, firstMessage: 'Find bakeries in Lyon' }],
            before: null,
        })
        const older = await callRoute(GET, mobileApi.listGeneralThreads, { params: { id: SCOUT }, query: { before: '2026-11-18T08:00:00.000Z' } })
        expect(await expectContract(mobileApi.listGeneralThreads, older)).toEqual({ threads: [], before: null })
    })

    it('lists only the threads of the origin asked for', async () => {
        const { GET } = await import('@/app/api/v1/agents/[id]/threads/route')
        const chats = await callRoute(GET, mobileApi.listGeneralThreads, { params: { id: SCOUT }, query: { origin: 'chat' } })
        expect(await expectContract(mobileApi.listGeneralThreads, chats)).toMatchObject({ threads: [{ id: THREAD }], before: null })
        const webhooks = await callRoute(GET, mobileApi.listGeneralThreads, { params: { id: SCOUT }, query: { origin: 'webhook' } })
        expect(await expectContract(mobileApi.listGeneralThreads, webhooks)).toEqual({ threads: [], before: null })
    })

    it('lists the runs of one routine, a page at a time', async () => {
        state.rows.sessions.push(...routineRuns.map(row => ({ ...row })))
        const { GET } = await import('@/app/api/v1/agents/[id]/threads/route')
        const weekly = await callRoute(GET, mobileApi.listGeneralThreads, { params: { id: SCOUT }, query: { routine: 'Weekly leads' } })
        expect(await expectContract(mobileApi.listGeneralThreads, weekly)).toMatchObject({ threads: [{ id: 'run-2', automationName: 'Weekly leads' }], before: null })
        const byTitle = await callRoute(GET, mobileApi.listGeneralThreads, { params: { id: SCOUT }, query: { routine: 'Daily digest', routineByTitle: 'true' } })
        expect(await expectContract(mobileApi.listGeneralThreads, byTitle)).toMatchObject({ threads: [{ id: 'run-1' }], before: null })
    })

    it('counts the threads of each place of its Threads sheet, one place per routine', async () => {
        state.rows.sessions.push(...routineRuns.map(row => ({ ...row })))
        const { GET } = await import('@/app/api/v1/agents/[id]/thread-places/route')
        expect(await expectContract(mobileApi.listThreadPlaces, await callRoute(GET, mobileApi.listThreadPlaces, { params: { id: SCOUT } }))).toEqual({
            chats: 1,
            fromCoworkers: 0,
            routines: [
                { name: 'Weekly leads', byTitle: false, source: 'schedule', runs: 1, lastFailed: false },
                { name: 'Daily digest', byTitle: true, source: 'trigger', runs: 1, lastFailed: true },
            ],
        })
    })

    it('lists its files, newest first, without the hidden folders nor the dependencies', async () => {
        const { GET } = await import('@/app/api/v1/agents/[id]/files/route')
        expect(await expectContract(mobileApi.listAgentFiles, await callRoute(GET, mobileApi.listAgentFiles, { params: { id: SCOUT } }))).toEqual({
            files: [
                { path: 'leads/lyon.csv', name: 'lyon.csv', size: 1_204, modifiedAt: '2026-11-18T09:20:00.000Z', kind: 'doc' },
                { path: 'report.pdf', name: 'report.pdf', size: 48_213, modifiedAt: '2026-11-17T18:00:00.000Z', kind: 'doc' },
                { path: 'leads/storefront.jpg', name: 'storefront.jpg', size: 310_552, modifiedAt: '2026-11-16T12:00:00.000Z', kind: 'media' },
            ],
            truncated: false,
        })
    })

    it('lists the apps it has, named from the catalog', async () => {
        const { GET } = await import('@/app/api/v1/agents/[id]/services/route')
        expect(await expectContract(mobileApi.listAgentServices, await callRoute(GET, mobileApi.listAgentServices, { params: { id: SCOUT } }))).toEqual([
            { key: 'hubspot', slug: 'hubspot', name: 'HubSpot', icon: 'https://cdn.rerun.build/services/hubspot.svg', category: 'crm', status: 'active', toolNames: ['hubspot'], authMethodId: 'oauth', installedAt: '2026-11-06T11:00:00.000Z' },
        ])
    })

    it('lists its skills', async () => {
        engine.listSkillSummaries.mockResolvedValue([{ slug: 'qualify-lead', name: 'Qualify a lead', description: 'Scores a bakery on its website and its reviews' }])
        const { GET } = await import('@/app/api/v1/agents/[id]/skills/route')
        expect(await expectContract(mobileApi.listAgentSkills, await callRoute(GET, mobileApi.listAgentSkills, { params: { id: SCOUT } }))).toEqual({ skills: [{ slug: 'qualify-lead', name: 'Qualify a lead', description: 'Scores a bakery on its website and its reviews' }] })
    })

    describe('its routines', () => {
        it('lists its scheduled tasks and its triggers as one list, the cron put in words', async () => {
            const { GET } = await import('@/app/api/v1/agents/[id]/routines/route')
            const { routines } = (await expectContract(mobileApi.listAgentRoutines, await callRoute(GET, mobileApi.listAgentRoutines, { params: { id: SCOUT } }))) as { routines: { kind: string; slug: string; enabled: boolean; cronLabel: string | null }[] }
            expect(routines.map(routine => [routine.kind, routine.slug, routine.enabled])).toEqual([
                ['schedule', 'weekly-leads', true],
                ['trigger', 'new-lead', false],
            ])
            expect(routines[0].cronLabel).toMatch(/Monday/)
        })

        it('switches a scheduled task off', async () => {
            const { PATCH } = await import('@/app/api/v1/agents/[id]/routines/[kind]/[slug]/route')
            expect(await expectContract(mobileApi.setAgentRoutineEnabled, await callRoute(PATCH, mobileApi.setAgentRoutineEnabled, { params: { id: SCOUT, kind: 'schedule', slug: 'weekly-leads' }, body: { enabled: false } }))).toBeUndefined()
            expect(engine.updateSchedule).toHaveBeenCalledWith(expect.anything(), 'scout', 'weekly-leads', { enabled: false })
        })

        it('switches a trigger on', async () => {
            const { PATCH } = await import('@/app/api/v1/agents/[id]/routines/[kind]/[slug]/route')
            expect(await expectContract(mobileApi.setAgentRoutineEnabled, await callRoute(PATCH, mobileApi.setAgentRoutineEnabled, { params: { id: SCOUT, kind: 'trigger', slug: 'new-lead' }, body: { enabled: true } }))).toBeUndefined()
            expect(engine.updateTrigger).toHaveBeenCalledWith(expect.anything(), 'scout', 'new-lead', { enabled: true })
        })

        it('answers a routine of an unknown kind as missing', async () => {
            const { PATCH } = await import('@/app/api/v1/agents/[id]/routines/[kind]/[slug]/route')
            const res = await callRoute(PATCH, mobileApi.setAgentRoutineEnabled, { params: { id: SCOUT, kind: 'cron', slug: 'weekly-leads' }, body: { enabled: false } })
            expect(res.status).toBe(404)
            await expectContract(mobileApi.setAgentRoutineEnabled, res, 404)
        })
    })
})
