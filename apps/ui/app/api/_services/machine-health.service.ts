import 'server-only'
import { diskAlertLevel, isMachineSaturated, type MachineHealthView, type MachineTransitionView } from '@rerun/contracts'
import { isMachineEntitled } from '@rerun/cloud/billing'
import { readMachine, readMachinePressure, readMachineTransition } from '@rerun/cloud/engines'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { getEngineHealth } from '@/lib/engine/client'
import { pickMachineAlert } from '@/lib/machine/machine-alert'
import { transitionView } from '@/lib/machine/machine-transition'

const UNKNOWN_TIME = { minutesLeft: null, progress: null }

// The machine of the workspace as the mobile Home shows it, with the rules of the web banner: the
// engine's own sample, the disk its host last read, and the host's view when the engine is silent.
// A self-hosted install has no host reading, so only the engine speaks there. A machine the teardown
// powered off or archived answers nothing: asking it would spend the full timeout at every read. A
// silent machine that is not saturated says what stopped it, as the web board does.
export async function readMachineHealthView(ctx: Pick<WorkspaceContext, 'workspace'>): Promise<MachineHealthView> {
    if (ctx.workspace.boxes_archived_at) return { alert: null, transition: archivedTransition(ctx.workspace.subscription_status) }
    if (ctx.workspace.boxes_disabled_at) return { alert: null, transition: null }
    const workspaceId = ctx.workspace.id
    const [machine, engine] = await Promise.all([readMachine(workspaceId).catch(() => null), findWorkspaceEngine(workspaceId).catch(() => null)])
    const health = engine ? await getEngineHealth(engine.conn).catch(() => null) : null
    const saturated = engine !== null && health === null && isMachineSaturated(await readMachinePressure(workspaceId).catch(() => null))
    const resources = health?.resources ?? null
    const diskLevel = machine ? diskAlertLevel(machine.usedDiskGib, machine.diskGib) : null
    const disk = machine && diskLevel ? { level: diskLevel, usedGib: machine.usedDiskGib ?? 0, diskGib: machine.diskGib, canAddStorage: false } : null
    const reading = engine !== null && health === null && !saturated ? await readMachineTransition(workspaceId).catch(() => null) : null
    const transition = reading ? transitionView(reading) : null
    const kind = pickMachineAlert(resources, saturated, disk)
    if (!kind) return { alert: null, transition }
    return {
        transition,
        alert: {
            kind,
            diskLevel: kind === 'disk' ? diskLevel : null,
            diskUsedGib: kind === 'disk' ? (machine?.usedDiskGib ?? null) : null,
            diskGib: kind === 'disk' ? (machine?.diskGib ?? null) : null,
            memoryLimitGb: kind === 'memory' && resources ? Math.round((resources.memory.limitMb / 1024) * 10) / 10 : null,
        },
    }
}

// An archived machine waits for its plan; once the workspace pays again, its archive is on its way back.
function archivedTransition(subscriptionStatus: string | null): MachineTransitionView {
    return isMachineEntitled(subscriptionStatus) ? { kind: 'restoring', ...UNKNOWN_TIME } : { kind: 'archived', ...UNKNOWN_TIME }
}
