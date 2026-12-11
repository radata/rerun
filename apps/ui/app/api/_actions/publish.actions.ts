'use server'

import { assertAgentInWorkspace, requireLightSessionActor, visibleAgentIds, type Actor } from '@/app/api/_auth/access'
import { requireAdminContext, requireWorkspaceContext } from '@/app/api/_auth/ownership'
import type { Database } from '@/app/api/database.types'
import { EMAIL_DELIVERY } from '@rerun/cloud/email'
import { effectivePolicy, isPublishPolicy, isPublishedAccess, type PublishPolicy } from '@/lib/published/access'
import {
    assertPublishedLinkInReach,
    closePublicLinks,
    countPublicLinks,
    dismissAccessRequest,
    getPublishedInWorkspace,
    listPublished,
    listWorkspacePublished,
    unpublishFile,
    unpublishInWorkspace,
    updatePublishedAccess,
    type AccessChange,
} from '@/lib/services/publish'
import { auditByOfCaller } from '@/app/api/_services/audit.service'
import { publishWithThumbnail } from '@/lib/services/publish-thumbnail'
import { getPageData, updatePageData, type PageData } from '@/lib/services/published-data'
import type { DataGrant } from '@/lib/published/data-grants'
import { loadPublished, memberTicketUrl } from '@/lib/published/gate'
import type { PublishedFile } from '@/lib/services/types'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { AppError, failure, failureOf, refusalOf, type ActionRefusal } from '@/lib/i18n/action-error'
import type { ActionResult } from './space.actions'
import { requireFeatureContext } from '@/lib/workspace/features.server'
import { isSubscriptionEntitled } from '@rerun/cloud/billing'
import { addPageDomain, checkPageDomain, listPageDomains, pageDomainsAvailable, removePageDomain, setPageDomainPage } from '@rerun/cloud/page-domains.server'
import type { WorkspaceDomain } from '@/lib/published/page-domain'
import { publishBaseOf } from '@/lib/published/origin'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { z } from 'zod'

async function reachablePublishedLink(slug: string): Promise<{ workspaceId: number; actor: Actor }> {
    const actor = await requireLightSessionActor()
    await assertPublishedLinkInReach(actor, slug)
    return { workspaceId: actor.workspaceId, actor }
}

async function reachablePublishedWorkspaceId(slug: string): Promise<number> {
    return (await reachablePublishedLink(slug)).workspaceId
}

// Files an agent has published (see lib/services/publish.ts). Read by the Files tab
// (components/AgentPanelFiles.tsx) to mark which workspace files are published, and by the
// coworker's Published tab.
export async function listPublishedAction(agentId: string): Promise<PublishedFile[]> {
    try {
        await requireFeatureContext('publish')
        const agent = await assertAgentInWorkspace(agentId)
        const { files } = await listPublished(agent.id)
        return files
    } catch {
        return []
    }
}

export async function listWorkspacePublishedAction(): Promise<PublishedFile[]> {
    try {
        await requireFeatureContext('publish')
        const actor = await requireLightSessionActor()
        return await listWorkspacePublished(actor.workspaceId, await visibleAgentIds(actor))
    } catch {
        return []
    }
}

export async function getPublishedAction(slug: string): Promise<PublishedFile | null> {
    try {
        return await getPublishedInWorkspace(await reachablePublishedWorkspaceId(slug), slug)
    } catch {
        return null
    }
}

// Where the chat's window loads a page: straight on its host with the member's ticket, so no page of
// the app (and its session) ever runs inside the frame. Null when the link is gone or out of reach, and
// where pages have no host of their own: the chat then shows the link as its card.
export async function openPublishedFrameAction(slug: string): Promise<string | null> {
    try {
        const { workspaceId, actor } = await reachablePublishedLink(slug)
        if (actor.kind !== 'user') return null
        const entry = await loadPublished(slug)
        if (!entry || entry.workspace_id !== workspaceId) return null
        return await memberTicketUrl(entry, actor.userId, { framed: true })
    } catch {
        return null
    }
}

// Publish a workspace file by hand from the Files tab. It starts with the access the workspace
// gives a new link, and the share dialog opens right after to change it.
export async function publishFileAction(agentId: string, path: string): Promise<{ success: boolean; url?: string; slug?: string } & Partial<ActionRefusal>> {
    try {
        await requireFeatureContext('publish')
        const agent = await assertAgentInWorkspace(agentId)
        const result = await publishWithThumbnail(agent.id, path, undefined, { audit: auditByOfCaller(undefined) })
        return { success: true, url: result.url, slug: result.slug }
    } catch (err) {
        return { success: false, ...refusalOf(err, 'publishFailed') }
    }
}

// Revoke a published file by its slug: deletes the copy and makes its URL stop working.
export async function unpublishFileAction(agentId: string, slug: string): Promise<{ success: boolean } & Partial<ActionRefusal>> {
    try {
        await requireFeatureContext('publish')
        const agent = await assertAgentInWorkspace(agentId)
        await unpublishFile(agent.id, { slug }, auditByOfCaller(undefined))
        return { success: true }
    } catch (err) {
        return { success: false, ...refusalOf(err, 'unpublishFailed') }
    }
}

export async function unpublishLinkAction(slug: string): Promise<ActionResult> {
    try {
        await requireFeatureContext('publish')
        await unpublishInWorkspace(await reachablePublishedWorkspaceId(slug), slug, auditByOfCaller(undefined))
        return { ok: true }
    } catch (err) {
        return failureOf(err, 'unpublishFailed')
    }
}

export async function updatePublishedAccessAction(slug: string, change: AccessChange): Promise<ActionResult<{ file: PublishedFile }>> {
    try {
        await requireFeatureContext('publish')
        if (!isPublishedAccess(change.access)) return failure('unknownAccess')
        if (change.access === 'invited' && !EMAIL_DELIVERY) return failure('noEmailForInvites')
        const file = await updatePublishedAccess(await reachablePublishedWorkspaceId(slug), slug, change)
        return { ok: true, file }
    } catch (err) {
        return failureOf(err, 'updateLinkFailed')
    }
}

// The tables a page reads live, and the others of the machine the person may open to it.
export async function getPublishedDataAction(slug: string): Promise<ActionResult<{ data: PageData }>> {
    try {
        await requireFeatureContext('publish')
        const { workspaceId, actor } = await reachablePublishedLink(slug)
        return { ok: true, data: await getPageData(workspaceId, slug, await visibleAgentIds(actor)) }
    } catch (err) {
        return failureOf(err, 'workspaceMachineUnreachable')
    }
}

export async function updatePublishedDataAction(slug: string, grants: DataGrant[]): Promise<ActionResult<{ data: PageData }>> {
    try {
        await requireFeatureContext('publish')
        const { workspaceId, actor } = await reachablePublishedLink(slug)
        return { ok: true, data: await updatePageData(workspaceId, slug, grants, await visibleAgentIds(actor)) }
    } catch (err) {
        return failureOf(err, 'updateLinkFailed')
    }
}

export async function dismissAccessRequestAction(slug: string): Promise<ActionResult> {
    try {
        await requireFeatureContext('publish')
        await dismissAccessRequest(await reachablePublishedWorkspaceId(slug), slug)
        return { ok: true }
    } catch (err) {
        return failureOf(err, 'updateLinkFailed')
    }
}

export type PublishSettings = { policy: PublishPolicy; publicLinks: number; invitesAvailable: boolean }

export async function getPublishSettingsAction(): Promise<PublishSettings | null> {
    try {
        const { workspace, supabase } = await requireWorkspaceContext()
        const [{ data }, publicLinks] = await Promise.all([
            selectMaybeSingle(supabase, 'workspaces', ['publish_policy'] as const, { id: workspace.id }),
            countPublicLinks(workspace.id),
        ])
        return { policy: effectivePolicy(data?.publish_policy), publicLinks, invitesAvailable: EMAIL_DELIVERY }
    } catch {
        return null
    }
}

// An admin's to change. "Nothing goes public" closes the links already public on the way.
export async function updatePublishPolicyAction(policy: PublishPolicy): Promise<ActionResult<{ closed: number }>> {
    try {
        await requireFeatureContext('publish')
        if (!isPublishPolicy(policy)) return failure('unknownPolicy')
        const { workspace, supabase } = await requireAdminContext('adminOnlyPublishing')
        const { error } = await supabase
            .from('workspaces')
            .update<Database['public']['Tables']['workspaces']['Update']>({ publish_policy: policy })
            .eq('id', workspace.id)
        if (error) return { ok: false, error: error.message }
        const closed = policy === 'never' ? await closePublicLinks(workspace.id) : 0
        return { ok: true, closed }
    } catch (err) {
        return failureOf(err, 'savePolicyFailed')
    }
}

// Who may point a domain at a page: an admin, of a workspace that pays (an organization pays for its
// own), since every domain costs a certificate.
type PageDomainBlock = 'adminOnly' | 'needsPlan'

function pageDomainBlockOf({ role, workspace }: Pick<WorkspaceContext, 'role' | 'workspace'>): PageDomainBlock | null {
    if (role !== 'admin') return 'adminOnly'
    return isSubscriptionEntitled(workspace.subscription_status) || workspace.organization_id ? null : 'needsPlan'
}

export type PageDomains = { available: boolean; blocked: PageDomainBlock | null; domains: WorkspaceDomain[] }

export async function listPageDomainsAction(): Promise<ActionResult<PageDomains>> {
    try {
        const ctx = await requireFeatureContext('publish')
        if (!pageDomainsAvailable()) return { ok: true, available: false, blocked: null, domains: [] }
        const [base, reach] = await Promise.all([publishBaseOf(ctx.workspace.id), requireLightSessionActor().then(visibleAgentIds)])
        const domains = await listPageDomains(ctx.workspace.id, slug => (base ? `${slug}.${base}` : null), reach)
        return { ok: true, available: true, blocked: pageDomainBlockOf(ctx), domains }
    } catch (err) {
        return failureOf(err)
    }
}

async function requirePageDomainContext(): Promise<WorkspaceContext> {
    const ctx = await requireFeatureContext('publish')
    const blocked = pageDomainBlockOf(ctx)
    if (blocked) throw new AppError(blocked === 'adminOnly' ? 'adminOnly' : 'pageDomainNeedsPlan')
    return ctx
}

const hostnameSchema = z.string().max(300)
const slugSchema = z.string().min(1).max(80)
const domainIdSchema = z.string().uuid()

export async function addPageDomainAction(hostname: string, slug: string): Promise<ActionResult> {
    try {
        const { workspace } = await requirePageDomainContext()
        await addPageDomain(workspace.id, hostnameSchema.parse(hostname), slugSchema.parse(slug))
        return { ok: true }
    } catch (err) {
        return failureOf(err)
    }
}

export async function checkPageDomainAction(domainId: string): Promise<ActionResult> {
    try {
        const { workspace } = await requirePageDomainContext()
        await checkPageDomain(workspace.id, domainIdSchema.parse(domainId))
        return { ok: true }
    } catch (err) {
        return failureOf(err)
    }
}

export async function changePageDomainPageAction(domainId: string, slug: string): Promise<ActionResult> {
    try {
        const { workspace } = await requirePageDomainContext()
        await setPageDomainPage(workspace.id, domainIdSchema.parse(domainId), slugSchema.parse(slug))
        return { ok: true }
    } catch (err) {
        return failureOf(err)
    }
}

export async function removePageDomainAction(domainId: string): Promise<ActionResult> {
    try {
        const { workspace } = await requirePageDomainContext()
        await removePageDomain(workspace.id, domainIdSchema.parse(domainId))
        return { ok: true }
    } catch (err) {
        return failureOf(err)
    }
}
