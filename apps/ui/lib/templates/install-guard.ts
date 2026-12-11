import { isPublicStatus, type TemplateStatus } from '@rerun/contracts'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/app/api/database.types'
import { AppError } from '@/lib/i18n/action-error'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

import { isInLibraryScope, libraryScopeOf } from './library-scope'
import { ORGANIZATION_REACH_COLUMNS } from './organization-reach'

// `isPlatformAdmin`: a member of the Rerun team, who previews any template and installs without a plan.
// `organizationStaff`: of the team of the organization that runs the workspace, who installs all of its templates.
export type TemplateInstaller = { workspaceId: number; userId: string | null; isPlatformAdmin: boolean; organizationStaff?: boolean }

// Who may copy a template, whoever asks (the app, a deep link, an API key). A live template installs
// for any member of a workspace with a plan; anything not yet public is a preview, reserved for the
// Rerun team. The plan is checked here rather than in the UI: an install lands paid compute, so
// calling it by hand must not be enough to skip the paywall.
export async function assertTemplateInstallable(supabase: SupabaseClient<Database>, slug: string, installer: TemplateInstaller): Promise<void> {
    const { data: template } = await selectMaybeSingle(supabase, 'templates', ['id', 'status', ...ORGANIZATION_REACH_COLUMNS] as const, { slug })
    if (!template) throw new AppError('templateSlugNotFound', { slug })

    // Out of its library, a template reads as missing: an agency's template is never confirmed to exist
    // outside its organization, not even to the Rerun team.
    const scope = await libraryScopeOf(supabase, installer)
    if ((template.organization_id || !installer.isPlatformAdmin) && !isInLibraryScope(template, scope)) throw new AppError('templateSlugNotFound', { slug })

    if (!isPublicStatus(template.status as TemplateStatus)) {
        if (installer.isPlatformAdmin) return
        throw new Error('Unauthorized')
    }
    if (installer.isPlatformAdmin) return

    const { data: workspace } = await selectMaybeSingle(supabase, 'workspaces', ['subscription_status', 'organization_id'] as const, { id: installer.workspaceId })
    const status = workspace?.subscription_status
    if (status !== 'active' && status !== 'trialing') throw new AppError(isManagedWorkspace(workspace) ? 'managedWorkspacePaused' : 'noActivePlan')
}
