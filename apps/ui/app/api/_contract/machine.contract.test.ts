import { mobileApi } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { CONTRACT_WORKSPACE, callRoute, contractContext, expectContract } from '@/test/mobile-contract'
import { fakeSupabase, tableResolver, type FakeSupabase } from '@/test/supabase-fake'

// The banner of the mobile Home: what the machine of the workspace has left, read as the app reads it.
const state = vi.hoisted(() => ({ db: null as FakeSupabase | null, ctx: null as WorkspaceContext | null, health: null as unknown, reading: null as unknown, pressure: null as unknown, transition: null as unknown }))

vi.mock('@/app/api/_auth/ownership', async importOriginal => (await import('@/test/mobile-contract')).ownershipMock(state, importOriginal))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => state.db?.client }))
vi.mock('@rerun/cloud/engines', () => ({ readMachine: async () => state.reading, readMachinePressure: async () => state.pressure, readMachineTransition: async () => state.transition }))
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ findWorkspaceEngine: async () => ({ conn: { baseUrl: 'http://engine.test', apiKey: 'k' } }) }))
vi.mock('@/lib/engine/client', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/engine/client')>()),
    getEngineHealth: async () => {
        if (state.health instanceof Error) throw state.health
        return state.health
    },
}))

const resources = (memory: 'ok' | 'full') => ({
    sampledAt: '2026-11-30T12:00:00.000Z',
    isolated: true,
    memory: { state: memory, usedMb: 6700, limitMb: 6912, availableMb: 300, pressure: 30, oomKills: 1 },
    cpu: { state: 'ok', pressure: 10 },
    disk: { state: 'ok', freeMb: 9000, totalMb: 19000 },
    top: [],
})

describe('the machine banner of the mobile app', () => {
    beforeEach(() => {
        state.db = fakeSupabase(tableResolver({}))
        state.ctx = contractContext(state.db)
        state.reading = { size: 'small', diskGib: 20, usedDiskGib: 9 }
        state.pressure = null
        state.transition = null
        state.health = { status: 'ok', activeAgents: 1, capabilities: [], resources: resources('ok') }
    })

    it('says nothing while the machine has room', async () => {
        const { GET } = await import('@/app/api/v1/machine/route')
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toEqual({ alert: null, transition: null })
    })

    it('names a full memory with what the coworkers share', async () => {
        state.health = { status: 'ok', activeAgents: 1, capabilities: [], resources: resources('full') }
        const { GET } = await import('@/app/api/v1/machine/route')
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toEqual({ transition: null, alert: { kind: 'memory', diskLevel: null, diskUsedGib: null, diskGib: null, memoryLimitGb: 6.8 } })
    })

    it('names a disk filling up, and a silent machine its host sees saturated', async () => {
        state.reading = { size: 'small', diskGib: 20, usedDiskGib: 18.5 }
        const { GET } = await import('@/app/api/v1/machine/route')
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toEqual({ transition: null, alert: { kind: 'disk', diskLevel: 'full', diskUsedGib: 18.5, diskGib: 20, memoryLimitGb: null } })

        state.health = new Error('timeout')
        state.pressure = { sampledAt: new Date().toISOString(), memAvailableMb: 1500, memoryPressure: 3, cpuPressure: 97, load1: 30 }
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toMatchObject({ alert: { kind: 'saturated' } })
    })

    it('says nothing of a machine that was powered off, without asking it', async () => {
        state.ctx = contractContext(state.db!, { workspace: { ...CONTRACT_WORKSPACE, boxes_disabled_at: '2026-11-29T08:00:00.000Z' } })
        state.reading = { size: 'small', diskGib: 20, usedDiskGib: 18.5 }
        state.health = new Error('must not be asked')
        const { GET } = await import('@/app/api/v1/machine/route')
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toEqual({ alert: null, transition: null })
    })

    it('says what stopped a silent machine its host does not see saturated', async () => {
        state.health = new Error('timeout')
        state.transition = { kind: 'backup', startedAt: new Date(Date.now() - 60_000).toISOString(), expectedMs: 4 * 60_000 }
        const { GET } = await import('@/app/api/v1/machine/route')
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toMatchObject({ alert: null, transition: { kind: 'backup', minutesLeft: expect.closeTo(3, 1) } })
    })

    it('says an archived machine waits for its plan, and comes back once the workspace pays again', async () => {
        state.health = new Error('must not be asked')
        const { GET } = await import('@/app/api/v1/machine/route')
        state.ctx = contractContext(state.db!, { workspace: { ...CONTRACT_WORKSPACE, boxes_archived_at: '2026-11-29T08:00:00.000Z', subscription_status: 'canceled' } })
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toEqual({ alert: null, transition: { kind: 'archived', minutesLeft: null, progress: null } })
        state.ctx = contractContext(state.db!, { workspace: { ...CONTRACT_WORKSPACE, boxes_archived_at: '2026-11-29T08:00:00.000Z', subscription_status: 'active' } })
        expect(await expectContract(mobileApi.getMachineHealth, await callRoute(GET, mobileApi.getMachineHealth))).toEqual({ alert: null, transition: { kind: 'restoring', minutesLeft: null, progress: null } })
    })
})
