import { beforeEach, describe, expect, it, vi } from 'vitest'

import { cancelRun, listRuns, patchAgent } from '@/lib/engine/client'
import { requestAgentActivationSync } from '@/trigger/sync-agent-activation'
import { fakeSupabase, writeMethodOf, type FakeSupabase, type SupabaseCall } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'
import { activateAgent, deactivateAgent, NO_FREE_SLOT_ERROR, reactivateAgentsAfterRestore, reconcileAgentActivation, stopAgentsOnEngine, wakePlanLimitedAgents } from './agent-activation.service'
import { pauseAgentSchedules, resumeAgentSchedules } from './agent.service'
import { getWorkspaceConnection } from './workspace-engine.service'
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))

vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/lib/engine/client', () => ({ patchAgent: vi.fn(), listRuns: vi.fn(), cancelRun: vi.fn() }))
vi.mock('@/trigger/sync-agent-activation', () => ({ requestAgentActivationSync: vi.fn() }))
vi.mock('./agent.service', () => ({ pauseAgentSchedules: vi.fn(), resumeAgentSchedules: vi.fn() }))
vi.mock('./workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn() }))

type Agent = { id: string; workspace_id: number; kind: 'coworker' | 'foreman'; template_id: string | null; disabled_at: string | null; disabled_reason: string | null; engine_agent_id: string | null; space_id: string | null }

let workspace: { max_agents: number | null; subscription_status: string | null }
let agents: Agent[]
let db: FakeSupabase
let agentsWriteError: { message: string } | null

function selectedColumns(calls: readonly SupabaseCall[]): string {
    return String(calls.find(call => call.method === 'select')?.args[0] ?? '')
}

function idFilter(calls: readonly SupabaseCall[]): unknown {
    return calls.find(call => call.method === 'eq' && call.args[0] === 'id')?.args[1]
}

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
    return { id, workspace_id: 1, kind: 'coworker', template_id: null, disabled_at: null, disabled_reason: null, engine_agent_id: `eng_${id}`, space_id: 'space_1', ...overrides }
}

beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    workspace = { max_agents: 2, subscription_status: 'active' }
    agents = []
    agentsWriteError = null
    db = fakeSupabase((table, calls) => {
        if (table === 'workspaces') return { data: workspace }
        if (table === 'agents' && writeMethodOf(calls)) return { error: agentsWriteError }
        if (table !== 'agents') return undefined
        const onlyCoworkers = calls.some(call => call.method === 'eq' && call.args[0] === 'kind' && call.args[1] === 'coworker')
        const active = agents.filter(row => !row.disabled_at && (!onlyCoworkers || row.kind === 'coworker'))
        if (selectedColumns(calls) === '*') return { count: active.length }
        const byId = idFilter(calls)
        if (byId) return { data: agents.find(row => row.id === byId) ?? null }
        return { data: active }
    })
    withServiceRole(db)
    vi.mocked(getWorkspaceConnection).mockResolvedValue({ url: 'http://box' } as never)
})

describe('reconcileAgentActivation', () => {
    it('switches off the newest agents above the limit', async () => {
        agents = [agent('a1'), agent('a2'), agent('a3'), agent('a4')]

        await expect(reconcileAgentActivation(1)).resolves.toEqual(['a3', 'a4'])

        const read = db.chainsOn('agents')[0]
        expect(read.find(call => call.method === 'order')?.args).toEqual(['created_at', { ascending: true }])
        const [update] = db.writes('agents')
        expect(update.payload).toEqual({ disabled_at: expect.any(String), disabled_reason: 'plan_limit' })
        expect(update.filters.map(call => call.args)).toEqual([['id', ['a3', 'a4']]])
    })

    // The webhook that called it answers 500 and Stripe retries, instead of a plan that no longer
    // pays for them leaving the coworkers running.
    it('throws when the coworkers cannot be switched off, and announces nothing', async () => {
        agents = [agent('a1'), agent('a2'), agent('a3')]
        agentsWriteError = { message: 'db down' }

        await expect(reconcileAgentActivation(1)).rejects.toThrow('could not switch off 1 coworkers of workspace 1: db down')
    })

    it('never counts nor switches off the Chief of Staff', async () => {
        agents = [agent('cos', { kind: 'foreman', space_id: null, engine_agent_id: 'foreman' }), agent('a1'), agent('a2'), agent('a3')]

        await expect(reconcileAgentActivation(1)).resolves.toEqual(['a3'])
    })

    it('switches off every agent when the plan is gone', async () => {
        workspace = { max_agents: 2, subscription_status: 'canceled' }
        agents = [agent('a1'), agent('a2')]

        await expect(reconcileAgentActivation(1)).resolves.toEqual(['a1', 'a2'])
    })

    it('writes nothing when the workspace is within its limit', async () => {
        agents = [agent('a1'), agent('a2')]
        await expect(reconcileAgentActivation(1)).resolves.toEqual([])
        expect(db.writes('agents')).toEqual([])
    })

    it('leaves a coworker switched off by hand as it is', async () => {
        agents = [agent('a1'), agent('a2', { disabled_at: 'x', disabled_reason: 'manual' }), agent('a3'), agent('a4')]

        await expect(reconcileAgentActivation(1)).resolves.toEqual(['a4'])
        expect(db.writes('agents')[0].filters.map(call => call.args)).toEqual([['id', ['a4']]])
    })

    it('reads nothing for an unlimited workspace', async () => {
        workspace = { max_agents: null, subscription_status: 'active' }
        await expect(reconcileAgentActivation(1)).resolves.toEqual([])
        expect(db.chainsOn('agents')).toHaveLength(0)
    })
})

describe('activateAgent', () => {
    it('throws for an unknown agent', async () => {
        await expect(activateAgent('ghost')).rejects.toThrow('Coworker not found')
    })

    it('does nothing for an agent that is already active', async () => {
        agents = [agent('a1')]
        await activateAgent('a1')
        expect(db.writes('agents')).toEqual([])
        expect(patchAgent).not.toHaveBeenCalled()
    })

    it('refuses an agent switched off by a template revocation', async () => {
        agents = [agent('a1', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: 'template_revoked:tpl_1' })]
        await expect(activateAgent('a1')).rejects.toThrow('This coworker came from a template subscription that has ended.')
        expect(db.writes('agents')).toEqual([])
    })

    it('refuses when no slot is free', async () => {
        agents = [agent('a1'), agent('a2'), agent('a3', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: 'plan_limit' })]
        await expect(activateAgent('a3')).rejects.toThrow(NO_FREE_SLOT_ERROR)
        expect(db.writes('agents')).toEqual([])
    })

    it('switches the agent back on and reaches its engine', async () => {
        agents = [agent('a1'), agent('a3', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: 'plan_limit' })]

        await activateAgent('a3')

        const [update] = db.writes('agents')
        expect(update.payload).toEqual({ disabled_at: null, disabled_reason: null })
        expect(update.filters.map(call => call.args)).toEqual([['id', 'a3']])
        expect(patchAgent).toHaveBeenCalledWith({ url: 'http://box' }, 'eng_a3', { enabled: true })
        expect(resumeAgentSchedules).toHaveBeenCalledWith('a3')
    })

    it('still counts as activated when the engine cannot be reached', async () => {
        agents = [agent('a3', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: null })]
        vi.mocked(patchAgent).mockRejectedValue(new Error('box asleep'))
        vi.mocked(resumeAgentSchedules).mockRejectedValue(new Error('box asleep'))

        await expect(activateAgent('a3')).resolves.toBeUndefined()
        expect(db.writes('agents')).toHaveLength(1)
    })

    it('says it failed when the switch cannot be written, and leaves the engine alone', async () => {
        agents = [agent('a3', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: 'plan_limit' })]
        agentsWriteError = { message: 'db down' }

        await expect(activateAgent('a3')).rejects.toMatchObject({ code: 'generic' })
        expect(patchAgent).not.toHaveBeenCalled()
        expect(resumeAgentSchedules).not.toHaveBeenCalled()
    })
})

describe('switching a coworker off by hand', () => {
    it('writes the manual reason, then stops its runs, its schedules and its engine flag', async () => {
        agents = [agent('a1')]
        vi.mocked(listRuns).mockResolvedValue([{ id: 'run_1' }, { id: 'run_2' }] as never)

        await deactivateAgent('a1')

        const [update] = db.writes('agents')
        expect(update.payload).toEqual({ disabled_at: expect.any(String), disabled_reason: 'manual' })
        expect(update.filters.map(call => call.args)).toEqual([['id', 'a1']])
        expect(listRuns).toHaveBeenCalledWith({ url: 'http://box' }, 'eng_a1', { status: 'running' })
        expect(cancelRun).toHaveBeenCalledWith({ url: 'http://box' }, 'eng_a1', 'run_1')
        expect(cancelRun).toHaveBeenCalledWith({ url: 'http://box' }, 'eng_a1', 'run_2')
        expect(pauseAgentSchedules).toHaveBeenCalledWith('a1')
        expect(patchAgent).toHaveBeenCalledWith({ url: 'http://box' }, 'eng_a1', { enabled: false })
        expect(requestAgentActivationSync).not.toHaveBeenCalled()
    })

    it('says it failed when the switch cannot be written, and stops nothing', async () => {
        agents = [agent('a1')]
        agentsWriteError = { message: 'db down' }

        await expect(deactivateAgent('a1')).rejects.toMatchObject({ code: 'generic' })
        expect(listRuns).not.toHaveBeenCalled()
        expect(pauseAgentSchedules).not.toHaveBeenCalled()
    })

    it('hands the engine half to the retried task when its box does not answer', async () => {
        agents = [agent('a1')]
        vi.mocked(listRuns).mockRejectedValue(new Error('box asleep'))
        vi.mocked(pauseAgentSchedules).mockRejectedValue(new Error('box asleep'))

        await expect(deactivateAgent('a1')).resolves.toBeUndefined()
        expect(db.writes('agents')).toHaveLength(1)
        expect(requestAgentActivationSync).toHaveBeenCalledWith(['a1'])
    })

    it('does nothing for a coworker already off', async () => {
        agents = [agent('a1', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: 'plan_limit' })]
        await deactivateAgent('a1')
        expect(db.writes('agents')).toEqual([])
        expect(requestAgentActivationSync).not.toHaveBeenCalled()
    })

    it('throws for an unknown coworker', async () => {
        await expect(deactivateAgent('ghost')).rejects.toThrow('Coworker not found')
    })

    it('switches back on with activateAgent when a slot is free', async () => {
        agents = [agent('a1'), agent('a2', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: 'manual' })]

        await activateAgent('a2')

        expect(db.writes('agents')[0].payload).toEqual({ disabled_at: null, disabled_reason: null })
        expect(resumeAgentSchedules).toHaveBeenCalledWith('a2')
    })

    it('refuses the Chief of Staff', async () => {
        agents = [agent('cos', { kind: 'foreman' })]
        await expect(deactivateAgent('cos')).rejects.toThrow('Coworker not found')
        expect(db.writes('agents')).toEqual([])
        expect(patchAgent).not.toHaveBeenCalled()
    })

    it('needs a free slot to switch back on, like the plan limit', async () => {
        agents = [agent('a1'), agent('a2'), agent('a3', { disabled_at: '2026-09-01T00:00:00Z', disabled_reason: 'manual' })]
        await expect(activateAgent('a3')).rejects.toThrow(NO_FREE_SLOT_ERROR)
        expect(db.writes('agents')).toEqual([])
    })
})

describe('stopAgentsOnEngine', () => {
    it('keeps going through the batch when one agent cannot be reached', async () => {
        agents = [agent('a1'), agent('a2')]
        vi.mocked(pauseAgentSchedules).mockImplementation(async id => {
            if (id === 'a1') throw new Error('box asleep')
        })
        vi.mocked(patchAgent).mockImplementation(async (_conn, engineAgentId) => {
            if (engineAgentId === 'eng_a1') throw new Error('box asleep')
            return undefined as never
        })

        await expect(stopAgentsOnEngine(['a1', 'a2'])).resolves.toEqual(['a1'])

        expect(pauseAgentSchedules).toHaveBeenCalledWith('a2')
        expect(patchAgent).toHaveBeenCalledWith({ url: 'http://box' }, 'eng_a1', { enabled: false })
        expect(patchAgent).toHaveBeenCalledWith({ url: 'http://box' }, 'eng_a2', { enabled: false })
    })

    it('skips the engine flag of an agent that never reached its engine', async () => {
        agents = [agent('a1', { engine_agent_id: null })]
        await expect(stopAgentsOnEngine(['a1'])).resolves.toEqual([])
        expect(pauseAgentSchedules).toHaveBeenCalledWith('a1')
        expect(patchAgent).not.toHaveBeenCalled()
    })
})

describe('wakePlanLimitedAgents and reactivateAgentsAfterRestore', () => {
    beforeEach(() => {
        db = fakeSupabase((table, calls) => {
            if (table === 'workspaces') return { data: workspace }
            if (table !== 'agents' || writeMethodOf(calls)) return undefined
            const byId = idFilter(calls)
            if (byId) return { data: agents.find(row => row.id === byId) ?? null }
            const byReason = calls.some(call => call.method === 'eq' && call.args[0] === 'disabled_reason')
            return { data: byReason ? agents.filter(row => row.disabled_reason === 'plan_limit') : agents.filter(row => !row.disabled_at) }
        })
        withServiceRole(db)
    })

    it('wakes the oldest switched-off agents the plan has room for, on the engine too', async () => {
        workspace = { max_agents: 2, subscription_status: 'active' }
        agents = [agent('a1', { disabled_at: 'x', disabled_reason: 'plan_limit' }), agent('a2', { disabled_at: 'x', disabled_reason: 'plan_limit' }), agent('a3', { disabled_at: 'x', disabled_reason: 'plan_limit' })]

        await expect(reactivateAgentsAfterRestore(1)).resolves.toEqual(['a1', 'a2'])

        const [update] = db.writes('agents')
        expect(update.payload).toEqual({ disabled_at: null, disabled_reason: null })
        expect(update.filters).toContainEqual({ table: 'agents', method: 'in', args: ['id', ['a1', 'a2']] })
        expect(patchAgent).toHaveBeenCalledWith(expect.anything(), 'eng_a1', { enabled: true })
        expect(patchAgent).toHaveBeenCalledWith(expect.anything(), 'eng_a2', { enabled: true })
        expect(resumeAgentSchedules).toHaveBeenCalledWith('a1')
    })

    it('leaves a template-revoked agent off', async () => {
        agents = [agent('a1', { disabled_at: 'x', disabled_reason: 'template_revoked' })]

        await expect(reactivateAgentsAfterRestore(1)).resolves.toEqual([])
        expect(db.writes('agents')).toEqual([])
    })

    it('wakes every capped agent of an unlimited plan without reaching the engine itself', async () => {
        workspace = { max_agents: null, subscription_status: 'active' }
        agents = [agent('a1'), agent('a4', { disabled_at: 'x', disabled_reason: 'plan_limit' }), agent('a5', { disabled_at: 'x', disabled_reason: 'plan_limit' })]

        await expect(wakePlanLimitedAgents(1)).resolves.toEqual({ woken: ['a4', 'a5'], active: ['a1'] })
        expect(db.writes('agents')[0].payload).toEqual({ disabled_at: null, disabled_reason: null })
        expect(patchAgent).not.toHaveBeenCalled()
    })

    it('never wakes a coworker switched off by hand', async () => {
        workspace = { max_agents: null, subscription_status: 'active' }
        agents = [agent('a1', { disabled_at: 'x', disabled_reason: 'manual' }), agent('a2', { disabled_at: 'x', disabled_reason: 'plan_limit' })]

        await expect(reactivateAgentsAfterRestore(1)).resolves.toEqual(['a2'])
        expect(patchAgent).not.toHaveBeenCalledWith(expect.anything(), 'eng_a1', expect.anything())
    })

    it('switches the agents still marked active back on on the engine', async () => {
        agents = [agent('a1')]

        await reactivateAgentsAfterRestore(1)

        expect(patchAgent).toHaveBeenCalledWith(expect.anything(), 'eng_a1', { enabled: true })
    })
})
