// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { SCOUT, engine, resetCoworkerContract, restoreCoworkerContract } from './coworker-contract.harness'
import { mobileApi } from '@rerun/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { callRoute, expectContract } from '@/test/mobile-contract'

describe('a coworker in the mobile app', () => {
    beforeEach(resetCoworkerContract)
    afterEach(restoreCoworkerContract)

    describe('a delegated task', () => {
        it('stops one task of a run', async () => {
            const { POST } = await import('@/app/api/v1/agents/[id]/runs/[runId]/tasks/[taskId]/cancel/route')
            expect(await expectContract(mobileApi.cancelSubRun, await callRoute(POST, mobileApi.cancelSubRun, { params: { id: SCOUT, runId: 'run_01JD8Z', taskId: 'task-2' } }))).toBeUndefined()
            expect(engine.cancelSubRun).toHaveBeenCalledWith(expect.anything(), 'scout', 'run_01JD8Z', 'task-2')
        })

        it('says so when the engine could not stop it', async () => {
            engine.cancelSubRun.mockRejectedValue(new Error('engine answered 409'))
            const { POST } = await import('@/app/api/v1/agents/[id]/runs/[runId]/tasks/[taskId]/cancel/route')
            const res = await callRoute(POST, mobileApi.cancelSubRun, { params: { id: SCOUT, runId: 'run_01JD8Z', taskId: 'task-2' } })
            expect(res.status).toBe(503)
            await expectContract(mobileApi.cancelSubRun, res, 503)
        })
    })

    describe('its screen', () => {
        it('opens the socket to watch it, through the relay of its host', async () => {
            const { POST } = await import('@/app/api/v1/agents/[id]/desktop/route')
            const socket = (await expectContract(mobileApi.openDesktop, await callRoute(POST, mobileApi.openDesktop, { params: { id: SCOUT }, body: { mode: 'watch', timeZone: 'Europe/Paris' } }))) as { socketUrl: string; dock: boolean }
            expect(socket.dock).toBe(true)
            expect(socket.socketUrl).toMatch(/^wss:\/\/relay-01\.rerun\.build\/box\/3\/desktop\/ws\?ticket=/)
            expect(engine.startDesktop).toHaveBeenCalledWith(expect.anything(), 'scout', 'Europe/Paris')
        })

        it('says so when the machine has no screen yet', async () => {
            engine.supportsDesktop.mockResolvedValue(false)
            const { POST } = await import('@/app/api/v1/agents/[id]/desktop/route')
            const res = await callRoute(POST, mobileApi.openDesktop, { params: { id: SCOUT }, body: { mode: 'drive' } })
            expect(res.status).toBe(503)
            await expectContract(mobileApi.openDesktop, res, 503)
        })

        it('opens its browser for the person to drive', async () => {
            const { POST } = await import('@/app/api/v1/agents/[id]/desktop/takeover/route')
            expect(await expectContract(mobileApi.startTakeover, await callRoute(POST, mobileApi.startTakeover, { params: { id: SCOUT }, body: { url: 'https://www.google.com/maps/search/boulangerie+lyon' } }))).toBeUndefined()
            expect(engine.startTakeover).toHaveBeenCalledWith(expect.anything(), 'scout', 'https://www.google.com/maps/search/boulangerie+lyon')
        })

        it('hands the browser back with the page it was left on', async () => {
            engine.finishTakeover.mockResolvedValue({ url: 'https://www.google.com/maps/place/Boulangerie+Saint-Paul', open: true })
            const { DELETE } = await import('@/app/api/v1/agents/[id]/desktop/takeover/route')
            const res = await callRoute(DELETE, mobileApi.finishTakeover, { params: { id: SCOUT }, query: { keepOpen: '1' } })
            expect(await expectContract(mobileApi.finishTakeover, res)).toEqual({ url: 'https://www.google.com/maps/place/Boulangerie+Saint-Paul', open: true })
            expect(engine.finishTakeover).toHaveBeenCalledWith(expect.anything(), 'scout', { keepOpen: true })
        })
    })
})
