'use server'

import { isPublicStatus, type TemplateStatus } from '@rerun/contracts'
import { z } from 'zod'
import { getAdminEmail } from '@/lib/auth/admin'
import { assertSpaceAccess } from '@/app/api/_auth/access'
import { getServerSession } from '@/supabase/session/getServerSession'
import { onlyServedInWorkspace } from '@/app/api/_services/service-editions.service'
import { loadServiceCatalog, type CatalogEntry } from '@/lib/templates/catalog'
import { LIBRARY_COLUMNS, toLibraryTemplates, type LibraryRow, type LibraryTemplate } from '@/lib/templates/library'
import { installTemplate, type TemplateInstallOutcome } from '@/lib/templates/install'
import { assertTemplateInstallable } from '@/lib/templates/install-guard'
import { isInLibraryScope, libraryRowsInScope, sessionLibraryScope } from '@/lib/templates/library-scope'
import { ORGANIZATION_REACH_COLUMNS } from '@/lib/templates/organization-reach'
import type { GridPosition } from '@/lib/board/types'
import { failureOf, type ActionFailure } from '@/lib/i18n/action-error'
import { createClient } from '@/supabase/server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { requireFeatureContext } from '@/lib/workspace/features.server'

// The library is the app's recruiting surface, so everyone reads it: a visitor gets what is
// published and flagged for the library, and an admin gets everything, so a draft can be checked in
// the app before it is published. `unlisted` is deliberately absent from the public list — it stays
// reachable by its shared link, which is the whole point of the status. The read goes through the
// service role because `agent_archives` sits outside the anon grant and everything private outside
// RLS, which is why the status filter is what enforces the rule here.
// What an admin is handed is not what an admin sees: the library shows them the public catalogue
// until they ask for a status, which is the client-side Status filter's job.
export async function listLibraryTemplatesAction(): Promise<LibraryTemplate[]> {
    const isAdmin = (await getAdminEmail()) !== null
    const supabase = createServiceRoleClient()

    // Being an admin only widens the statuses read; everything else works the same for them as for
    // anybody else.
    const statuses: TemplateStatus[] = isAdmin ? ['published', 'unlisted', 'draft'] : ['published']
    const rows = await libraryRowsInScope(supabase, await sessionLibraryScope(supabase), statuses)
    return toLibraryTemplates(rows)
}

// The New agent dialog draws its logos and searches by name over the whole catalog. Nothing here is
// private: `services` rows are the public catalog, hence the session client rather than the
// service role.
export async function listConnectorCatalogAction(): Promise<CatalogEntry[]> {
    const supabase = await createClient()
    const [catalog, { workspace }] = await Promise.all([loadServiceCatalog(supabase), getServerSession()])
    return onlyServedInWorkspace([...catalog.values()], workspace?.id)
}

// A shared template link is not a listing: `show_in_library` gates the in-app browser and has no
// say here, and an unlisted template is exactly the case this serves. The status filter is what
// enforces the rule, so an unpublished slug reads as "no longer available" rather than confirming
// it exists — unless the caller is the admin, who needs to preview the link. LIBRARY_COLUMNS reads
// `agent_archives`, but toLibraryTemplates only keeps the agent names, so the private bucket paths
// never cross the wire.
export async function getSharedTemplateAction(slug: string): Promise<LibraryTemplate | null> {
    const parsed = z.string().trim().min(1).max(200).safeParse(slug)
    if (!parsed.success) return null
    const isAdmin = (await getAdminEmail()) !== null
    const supabase = createServiceRoleClient()
    const { data } = await selectMaybeSingle(supabase, 'templates', [...LIBRARY_COLUMNS, ...ORGANIZATION_REACH_COLUMNS] as const, { slug: parsed.data })
    if (!data) return null
    // An organization's template is only ever found from the workspaces it is offered to, and Rerun's
    // own are gone where the organization switched them off.
    if ((data.organization_id || !isAdmin) && !isInLibraryScope(data, await sessionLibraryScope(supabase))) return null
    const row = data as LibraryRow
    if (!isAdmin && !isPublicStatus(row.status as TemplateStatus)) return null
    return toLibraryTemplates([row])[0] ?? null
}

// The anchors are where the user dropped each agent, in the template's own install order. They are
// optional: a programmatic install still lets the server pick free cells.
const installInputSchema = z.object({
    slug: z.string().min(1),
    spaceId: z.string().uuid(),
    positions: z.array(z.object({ col: z.number().int(), row: z.number().int() })).optional(),
    again: z.boolean().optional(),
})

export type InstallTemplateResult = ({ ok: true } & TemplateInstallOutcome) | ActionFailure

// The target space comes from the client but its workspace never does: assertSpaceAccess resolves
// it from the session, so an id from somewhere else resolves to "Box not found". That check, at
// `manage` on the Box, is the write authorization; the template's status then decides who may copy it,
// since a shared link makes this reachable by anyone, not just the admin library.
export async function installTemplateAction(input: { slug: string; spaceId: string; positions?: GridPosition[]; again?: boolean }): Promise<InstallTemplateResult> {
    try {
        await requireFeatureContext('createCoworkers')
        const { slug, spaceId, positions, again } = installInputSchema.parse(input)
        const { actor } = await assertSpaceAccess(spaceId, 'manage')
        const workspace_id = actor.workspaceId
        const supabase = createServiceRoleClient()

        const [{ user }, adminEmail] = await Promise.all([getServerSession(), getAdminEmail()])
        await assertTemplateInstallable(supabase, slug, { workspaceId: workspace_id, userId: user?.id ?? null, isPlatformAdmin: adminEmail !== null, organizationStaff: actor.kind === 'user' && !!actor.organizationStaff })

        const outcome = await installTemplate(supabase, slug, { workspaceId: workspace_id, spaceId, actor, positions, again })
        return { ok: true, ...outcome }
    } catch (err) {
        return failureOf(err, 'importTemplateFailed')
    }
}
