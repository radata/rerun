'use server'

import { requireWorkspaceId } from '@/app/api/_auth/ownership'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { restoreStageOf, type RestoreStage } from '@/lib/archive/restore-stage'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

// `workspace_archives` is service-role only: the restoring banner learns its stage through here,
// and never sees the archive row itself.
export async function getWorkspaceRestoreStageAction(): Promise<RestoreStage | null> {
    const workspaceId = await requireWorkspaceId()
    const supabase = createServiceRoleClient()
    const { data: workspace } = await selectMaybeSingle(supabase, 'workspaces', ['boxes_archived_at'] as const, { id: workspaceId })
    if (!workspace?.boxes_archived_at) return null

    const [{ data: archives }, engine] = await Promise.all([
        selectMany(supabase, 'workspace_archives', ['status', 'error_message'] as const, { workspace_id: workspaceId }, { column: 'created_at', ascending: false }, 1),
        findWorkspaceEngine(workspaceId),
    ])
    return restoreStageOf(archives?.[0] ?? null, !!engine)
}
