import { agentKindPolicy } from '@rerun/contracts'
import type { Database } from '@/app/api/database.types'
import { cancelRun as engineCancelRun, listRuns as engineListRuns, patchAgent as enginePatchAgent } from '@/lib/engine/client'
import { SWITCHED_OFF_BY_HAND, canSwitchBackOnReason } from '@/lib/board/types'
import { requestAgentActivationSync } from '@/trigger/sync-agent-activation'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll, selectSingle } from '@/supabase/supabase-helpers'
import { pauseAgentSchedules, resumeAgentSchedules } from './agent.service'
import { PLAN_LIMIT_REASON, activeAgentLimit, hasFreeAgentSlot } from './capacity.service'
import { getWorkspaceConnection } from './workspace-engine.service'
import { AppError } from '@/lib/i18n/action-error'
import { emitCoworkerChange } from '@/lib/webhooks/hub-events'

// Losing a plan never destroys work: a downgrade or a cancellation switches agents off and leaves
// them where they are, and buying the capacity back is what lets the user switch them on again.
//
// The split mirrors the template revocation service: the DB flag is written synchronously because
// it is what every gate reads, while reaching the engine can hang on a box that is asleep and is
// therefore handed to a Trigger task.

type AgentUpdate = Database['public']['Tables']['agents']['Update']

// Switch off whatever exceeds the workspace's current allowance, oldest agents first: the ones the
// user built their setup around stay up, the newest go quiet. Never switches anything back on:
// regaining capacity frees slots, and filling them is an explicit choice (activateAgent), a trial
// turning into a plan, or an archive coming back (wakePlanLimitedAgents).
// Returns the ids that were switched off, for the caller to hand to the engine.
export async function reconcileAgentActivation(workspaceId: number): Promise<string[]> {
    const limit = await activeAgentLimit(workspaceId)
    if (limit === null) return []

    const supabase = createServiceRoleClient()
    const { data: active, error: readError } = await selectAll(supabase, 'agents', ['id'] as const, { workspace_id: workspaceId, kind: 'coworker', disabled_at: { isNull: true } }, { column: 'created_at', ascending: true })
    if (readError) throw new Error(`[activation] could not read the coworkers of workspace ${workspaceId}: ${readError.message}`)

    const excess = (active ?? []).slice(limit).map(agent => agent.id)
    if (excess.length === 0) return []

    const { error } = await supabase
        .from('agents')
        .update<AgentUpdate>({ disabled_at: new Date().toISOString(), disabled_reason: PLAN_LIMIT_REASON })
        .in('id', excess)
    if (error) throw new Error(`[activation] could not switch off ${excess.length} coworkers of workspace ${workspaceId}: ${error.message}`)

    for (const agentId of excess) void emitCoworkerChange(agentId, 'coworker.paused', { reason: PLAN_LIMIT_REASON })
    return excess
}

// The DB half of switching back on what the plan's limit had switched off, oldest first, as many as
// the plan now has room for. Two moments call it: a trial turning into a plan, whose limit of
// active coworkers is gone, and an archive coming back (reactivateAgentsAfterRestore). Returns the
// ids it woke, for the caller to reach their engine.
export async function wakePlanLimitedAgents(workspaceId: number): Promise<{ woken: string[]; active: string[] }> {
    const limit = await activeAgentLimit(workspaceId)
    if (limit === 0) return { woken: [], active: [] }

    const supabase = createServiceRoleClient()
    const [{ data: active, error: activeError }, { data: switchedOff, error: switchedOffError }] = await Promise.all([
        selectAll(supabase, 'agents', ['id'] as const, { workspace_id: workspaceId, kind: 'coworker', disabled_at: { isNull: true } }),
        selectAll(supabase, 'agents', ['id'] as const, { workspace_id: workspaceId, kind: 'coworker', disabled_reason: PLAN_LIMIT_REASON }, { column: 'created_at', ascending: true }),
    ])
    const readError = activeError ?? switchedOffError
    if (readError) throw new Error(`[activation] could not read the coworkers of workspace ${workspaceId}: ${readError.message}`)
    const freeSlots = limit === null ? Infinity : Math.max(0, limit - (active ?? []).length)
    const woken = (switchedOff ?? []).slice(0, freeSlots).map(agent => agent.id)

    if (woken.length > 0) {
        const { error } = await supabase.from('agents').update<AgentUpdate>({ disabled_at: null, disabled_reason: null }).in('id', woken)
        if (error) throw new Error(`[activation] could not switch back on ${woken.length} coworkers of workspace ${workspaceId}: ${error.message}`)
    }
    for (const agentId of woken) void emitCoworkerChange(agentId, 'coworker.resumed', { reason: 'plan' })
    return { woken, active: (active ?? []).map(agent => agent.id) }
}

// A workspace that lost its plan was archived with every agent off, and paying again restores it:
// the customer was promised it comes back as they left it, so the agents the plan has room for wake
// up with it, oldest first, as reconcileAgentActivation would have kept them. Runs once the restored
// engine passed its canary.
export async function reactivateAgentsAfterRestore(workspaceId: number): Promise<string[]> {
    const { woken, active } = await wakePlanLimitedAgents(workspaceId)

    // Every agent the plan runs, not only the ones just woken: the archive was taken with all of
    // them switched off on the engine.
    for (const agentId of active) await startAgentOnEngine(agentId)
    for (const agentId of woken) await startAgentOnEngine(agentId)
    return woken
}

export const NO_FREE_SLOT_ERROR = 'No free coworker slot on your plan. Start Pro for unlimited coworkers, or delete a coworker to make room.'

// The only way an agent is ever switched back on, whether the plan or someone switched it off. It
// always needs a free slot: switching off frees one, and switching back on without one would turn a
// trial's limit into a scheduling game.
export async function activateAgent(agentId: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['workspace_id', 'disabled_at', 'disabled_reason'] as const, { id: agentId })
    if (!agent) throw new AppError('coworkerNotFound')
    if (!agent.disabled_at) return
    if (!canSwitchBackOnReason(agent.disabled_reason)) throw new AppError('templateSubscriptionEnded')
    if (!(await hasFreeAgentSlot(agent.workspace_id))) throw new AppError('noFreeCoworkerSlot')

    await writeAgentSwitch(agentId, { disabled_at: null, disabled_reason: null })
    void emitCoworkerChange(agentId, 'coworker.resumed', { reason: 'activated' })

    // The flag above is what every gate reads, so the agent is usable from here on. Reaching its
    // box can still fail (asleep, updating), and that must not read as a failed activation: the
    // worst case is schedules that stay paused until the next attempt.
    await startAgentOnEngine(agentId)
}

// The switch someone flipped: a write that did not land says so, instead of the coworker
// reading as switched while every gate still sees it as it was.
async function writeAgentSwitch(agentId: string, update: Pick<AgentUpdate, 'disabled_at' | 'disabled_reason'>): Promise<void> {
    const { error } = await createServiceRoleClient().from('agents').update<AgentUpdate>(update).eq('id', agentId)
    if (!error) return
    console.error('[activation] could not switch', agentId, error.message)
    throw new AppError('generic')
}

// Someone switching a coworker off by hand: it keeps its SOUL, skills, files and place on the board,
// and nothing the plan does switches it back on (wakePlanLimitedAgents reads plan_limit only). The
// engine is reached before answering, as activateAgent does, so switching it back on right after
// finds its schedules already recorded. A box that does not answer gets the retried task instead.
export async function deactivateAgent(agentId: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['kind', 'disabled_at'] as const, { id: agentId })
    // Only a coworker of the board is switched off: the Chief of Staff has no switch to come back with.
    if (!agent || !agentKindPolicy(agent.kind).onBoard) throw new AppError('coworkerNotFound')
    if (agent.disabled_at) return

    await writeAgentSwitch(agentId, { disabled_at: new Date().toISOString(), disabled_reason: SWITCHED_OFF_BY_HAND })
    void emitCoworkerChange(agentId, 'coworker.paused', { reason: SWITCHED_OFF_BY_HAND })

    await attempt(`cancel the runs of ${agentId}`, () => cancelRunningRuns(agentId))
    const paused = await attempt(`pause the schedules of ${agentId}`, () => pauseAgentSchedules(agentId))
    const flagged = await attempt(`switch off ${agentId}`, () => setEngineAgentEnabled(agentId, false))
    if (!paused || !flagged) await requestAgentActivationSync([agentId])
}

async function cancelRunningRuns(agentId: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['engine_agent_id', 'workspace_id'] as const, { id: agentId })
    const engineAgentId = agent?.engine_agent_id
    if (!agent || !engineAgentId) return

    const conn = await getWorkspaceConnection(agent.workspace_id)
    const running = await engineListRuns(conn, engineAgentId, { status: 'running' })
    for (const run of running) await attempt(`cancel run ${run.id} of ${agentId}`, () => engineCancelRun(conn, engineAgentId, run.id))
}

// The engine half of a deactivation. Pausing the schedules is what stops an agent from waking
// itself up; the config flag is what stops its peers from calling it. Both are best-effort per
// agent: one unreachable box must not leave the rest of the batch running. Returns the agents left
// running, for the task to be retried on.
export async function stopAgentsOnEngine(agentIds: string[]): Promise<string[]> {
    const failed: string[] = []
    for (const agentId of agentIds) {
        const paused = await attempt(`pause the schedules of ${agentId}`, () => pauseAgentSchedules(agentId))
        const flagged = await attempt(`switch off ${agentId}`, () => setEngineAgentEnabled(agentId, false))
        if (!paused || !flagged) failed.push(agentId)
    }
    return failed
}

export async function startAgentOnEngine(agentId: string): Promise<void> {
    await attempt(`switch on ${agentId}`, () => setEngineAgentEnabled(agentId, true))
    await attempt(`resume the schedules of ${agentId}`, () => resumeAgentSchedules(agentId))
}

// The two engine calls are independent: an engine too old to know the config flag must not cost
// the agent its schedules, and a box that is asleep must not stop the rest of a batch.
async function attempt(what: string, run: () => Promise<void>): Promise<boolean> {
    try {
        await run()
        return true
    } catch (err) {
        console.error(`[activation] failed to ${what}`, err)
        return false
    }
}

export async function setEngineAgentEnabled(agentId: string, enabled: boolean): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['engine_agent_id', 'workspace_id'] as const, { id: agentId })
    if (!agent?.engine_agent_id) return

    const conn = await getWorkspaceConnection(agent.workspace_id)
    await enginePatchAgent(conn, agent.engine_agent_id, { enabled })
}
