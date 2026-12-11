import 'server-only'

import { isPublicStatus, type TemplateStatus } from '@rerun/contracts'
import { workspaceActor, type Actor } from '@/app/api/_auth/access'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { analyzeCompanyProfile } from '@/lib/company/profile'
import { asString, requireString } from '@/lib/mcp/args'
import { installAgentShare, type AgentShareInstallOutcome } from '@/lib/agents/share-install'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { installTemplate, type TemplateInstallOutcome } from '@/lib/templates/install'
import { toLibraryTemplates, type LibraryTemplate } from '@/lib/templates/library'
import { isInLibraryScope, libraryRowsInScope, libraryScopeOf } from '@/lib/templates/library-scope'
import { ORGANIZATION_REACH_COLUMNS } from '@/lib/templates/organization-reach'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { startAgentSetup } from './setup-handoff'

// The gestures of the Chief of Staff that reach for the library and the company website: reading a
// site, showing the library, installing a template or a shared coworker, and handing it over to its
// setup.

// Only what fits in a chat. The full LibraryTemplate carries a long description, a gallery and an
// editorial agent list, and the model never needs any of it to pick three candidates.
type TemplateBrief = { slug: string; title: string; tagline: string; category: string; agents: number; connectors: string[]; setupMinutes: number }

const TEMPLATE_LIMIT = 8

// What the tools acting on the workspace rather than on the person read. The engine foreman calls
// them with no session behind it, as the account owner.
// `actor` is whose access an install runs with: the member behind a foreman turn, or, left out, the
// workspace itself.
export type WorkspaceActor = Pick<WorkspaceContext, 'supabase' | 'userId'> & { workspace: Pick<WorkspaceContext['workspace'], 'id'>; actor?: Actor }

// The member behind the turn, never the account owner the tools otherwise act as: an organization's
// internal templates are for its team, whoever made the workspace.
const isStaff = (ctx: WorkspaceActor) => ctx.actor?.kind === 'user' && !!ctx.actor.organizationStaff
const memberOf = (ctx: WorkspaceActor) => (ctx.actor?.kind === 'user' ? ctx.actor.userId : null)

function brief(template: LibraryTemplate): TemplateBrief {
    return {
        slug: template.slug,
        title: template.title,
        tagline: template.tagline,
        category: template.category,
        agents: template.archiveAgentNames.length,
        connectors: template.connectors.map(connector => connector.slug),
        setupMinutes: template.setupMinutes,
    }
}

// What the onboarding is allowed to offer: the templates of this workspace's library.
async function listTemplates(ctx: WorkspaceActor, args: Record<string, unknown>): Promise<unknown> {
    const category = asString(args.category)
    const query = asString(args.query)?.toLowerCase()

    // The library of this workspace as its organization set it, read for the member behind the turn.
    const scope = await libraryScopeOf(ctx.supabase, { workspaceId: ctx.workspace.id, organizationStaff: isStaff(ctx), userId: memberOf(ctx) })
    const templates = toLibraryTemplates(await libraryRowsInScope(ctx.supabase, scope))
        .filter(template => template.archiveAgentNames.length > 0)
        .filter(template => (category ? template.category === category : true))
        .filter(template => (query ? `${template.title} ${template.tagline} ${template.tags.join(' ')}`.toLowerCase().includes(query) : true))

    // Featured first when nothing else separates them: it is the editorial order the library shows.
    const ranked = [...templates].sort((a, b) => Number(b.featured) - Number(a.featured))
    return { templates: ranked.slice(0, TEMPLATE_LIMIT).map(brief), total: ranked.length }
}

async function installFromLibrary(ctx: WorkspaceActor, args: Record<string, unknown>): Promise<TemplateInstallOutcome> {
    const slug = requireString(args.slug, 'slug')
    const boxId = requireString(args.boxId, 'boxId')

    const { data: space } = await selectMaybeSingle(ctx.supabase, 'spaces', ['id'] as const, { id: boxId, workspace_id: ctx.workspace.id })
    if (!space) throw new Error(`No Box with id ${boxId} in this workspace.`)

    // Only a live template of the library this workspace sees: an organization's never leaves it, and a
    // draft (a template taken off the library included) reads as missing.
    const [{ data: template }, scope] = await Promise.all([selectMaybeSingle(ctx.supabase, 'templates', ['status', ...ORGANIZATION_REACH_COLUMNS] as const, { slug }), libraryScopeOf(ctx.supabase, { workspaceId: ctx.workspace.id, organizationStaff: isStaff(ctx), userId: memberOf(ctx) })])
    if (!template || !isPublicStatus(template.status as TemplateStatus) || !isInLibraryScope(template, scope)) throw new Error(`No template found with slug "${slug}"`)

    // Reported whole: a template that lands three agents out of four is a sentence the foreman has
    // to say, not a failure to swallow.
    return installTemplate(ctx.supabase, slug, { workspaceId: ctx.workspace.id, spaceId: boxId, actor: ctx.actor ?? workspaceActor(ctx.workspace.id) })
}

// The mirror of install_template, for a link that carries one agent. installAgentShare re-checks
// the plan itself, so a workspace without one is refused here too rather than half-installed.
async function installFromShare(ctx: WorkspaceActor, args: Record<string, unknown>): Promise<AgentShareInstallOutcome> {
    const token = requireString(args.token, 'token')
    const boxId = requireString(args.boxId, 'boxId')

    const { data: space } = await selectMaybeSingle(ctx.supabase, 'spaces', ['id'] as const, { id: boxId, workspace_id: ctx.workspace.id })
    if (!space) throw new Error(`No Box with id ${boxId} in this workspace.`)

    return installAgentShare(createServiceRoleClient(), token, { workspaceId: ctx.workspace.id, spaceId: boxId, actor: ctx.actor ?? workspaceActor(ctx.workspace.id) })
}

export async function dispatchWorkspaceOnboardingTool(ctx: WorkspaceActor, name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
        case 'analyze_website':
            return analyzeCompanyProfile(requireString(args.url, 'url'))
        case 'list_templates':
            return listTemplates(ctx, args)
        case 'install_template':
            return installFromLibrary(ctx, args)
        case 'install_shared_agent':
            return installFromShare(ctx, args)
        case 'start_agent_setup':
            return startAgentSetup(ctx, args)
        default:
            throw new Error(`Unknown tool: ${name}`)
    }
}
