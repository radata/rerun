import 'server-only'
import type { MachineSaturationView } from '@rerun/contracts'
import { readMachineSaturation } from '@rerun/cloud/engines'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { RUN_END_EVENTS } from '@/app/api/_services/run-alert.service'
import { buildSaturationRecap, SATURATION_RECAP_WINDOW_MS } from '@/lib/machine/saturation-recap'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll } from '@/supabase/supabase-helpers'

// How long the machine of the workspace was saturated over the last 24 hours, and the runs that
// failed meanwhile, for the reminder of the web app and the mobile Home. Its host is what samples the
// machine: a self-hosted install, or a machine powered off or archived, has nothing to tell.
export async function readMachineSaturationView(ctx: { workspace: Pick<WorkspaceContext['workspace'], 'id' | 'boxes_disabled_at' | 'boxes_archived_at'> }, now: Date = new Date()): Promise<MachineSaturationView> {
    if (ctx.workspace.boxes_disabled_at || ctx.workspace.boxes_archived_at) return { recap: null }
    const since = new Date(now.getTime() - SATURATION_RECAP_WINDOW_MS)
    const samples = await readMachineSaturation(ctx.workspace.id, since)
    if (!samples || samples.saturatedAt.length === 0) return { recap: null }
    const { data, error } = await selectAll(createServiceRoleClient(), 'notifications', ['created_at'] as const, { workspace_id: ctx.workspace.id, kind: 'error', event: RUN_END_EVENTS, created_at: { gte: since.toISOString() } })
    if (error) throw new Error(error.message)
    return { recap: buildSaturationRecap(samples, (data ?? []).map(row => row.created_at), now) }
}
