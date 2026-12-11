import 'server-only'
import { COWORKER_IMAGE_LIMIT, EMPTY_THEME, parseCoworkerImageLibrary, parseMachineSize, workspaceSetupSchema, type OrganizationApi, type OrganizationCoworkerImage, type OrganizationOperationName, type OrganizationView, type OrganizationWorkspace, type WorkspaceSetup } from '@rerun/contracts'
import type { z } from 'zod'

import { workspaceActor } from '@/app/api/_auth/access'
import { AuthorizationError } from '@/app/api/_auth/errors'
import { changeMemberBoxScope } from '@/app/api/_services/members.service'
import { grantSpaceAccess, listSpaceGrants, revokeSpaceAccess } from '@/app/api/_services/space-access.service'
import { getCreditUsage } from '@/ee/services/credit-usage.service'
import type { OrganizationApiKey } from '@/ee/services/organization-api-keys.service'
import { readOrganization, readOrganizationWorkspaces, requireOrganizationWorkspace, type OrganizationContext, type OrganizationWorkspaceRow } from '@/ee/services/organization-context.service'
import { allocateOrganizationCredit, loadOrganizationCredit, reserveBalanceMicros, takeBackOrganizationCredit } from '@/ee/services/organization-credit.service'
import { inviteOrganizationWorkspaceMember, listOrganizationWorkspaceMembers, pendingInvitationUrl, removeOrganizationWorkspaceMember, resendOrganizationWorkspaceInvitation, revokeOrganizationWorkspaceInvitation, setOrganizationWorkspaceMemberRole } from '@/ee/services/organization-members.service'
import { hostCoworkerImage, readCoworkerImageLibrary, writeCoworkerImageLibrary } from '@/ee/services/organization-coworker-images.service'
import { brandSettingsOf, saveOrganizationBrand } from '@/ee/services/organization-settings.service'
import { saveOrganizationTheme } from '@/ee/services/organization-theme.service'
import { storedTheme } from '@/ee/services/organization-brand.service'
import { loadOrganizationModels, saveOrganizationModels } from '@/ee/services/organization-models.service'
import { loadOrganizationDefaults, loadWorkspaceAccess, saveOrganizationDefaults, saveWorkspaceAccess } from '@/ee/services/organization-workspace-access.service'
import { checkWorkspaceModelSettings, loadWorkspaceModels, saveWorkspaceModels, type WorkspaceModelsView } from '@/ee/services/organization-workspace-models.service'
import { createOrganizationWebhook, deleteOrganizationWebhook, listOrganizationWebhooks } from '@/ee/services/organization-webhooks.service'
import { inviteTeamMember, listOrganizationTeam, removeTeamMember, revokeTeamInvitation } from '@/ee/services/organization-team.service'
import {
    archiveOrganizationWorkspace,
    countActiveWorkspaces,
    createOrganizationWorkspaceFor,
    deleteOrganizationWorkspace,
    restoreOrganizationWorkspace,
    summarizeOrganizationWorkspaces,
    updateOrganizationWorkspaceDetails,
    type OrganizationWorkspaceSummary,
} from '@/ee/services/organization-workspaces.service'
import { resizeOrganizationWorkspace } from '@/ee/services/organization-machines.service'
import { organizationWorkspaceStatus } from '@/ee/lib/organizations/workspace-state'
import { AppError, type ActionFailure, type ErrorCode } from '@/lib/i18n/action-error'
import { keyAllows } from '@/lib/mcp/key-access'
import { randomUuid } from '@/lib/random-uuid'
import { selectAll } from '@/supabase/supabase-helpers'
import { OrganizationApiFailure } from './errors'
import { SETUP_STALE_AFTER_MS, startWorkspaceSetup, stoppedSetup } from './setup'
import { createOrganizationTemplate, deleteOrganizationTemplate, installOrganizationTemplates, listOrganizationTemplates, loadOrganizationTemplate, recaptureOrganizationTemplate, toApiTemplate, updateOrganizationTemplate } from '@/ee/services/organization-templates.service'
import { keyReachOf, ORGANIZATION_AUDIT_CALL, runAccountTool, WORKSPACE_TOOL_DEFS, workspaceToolAccess } from './workspace-tools'

const BY_ORGANIZATION = ORGANIZATION_AUDIT_CALL.by

export type OrganizationApiCall = { ctx: OrganizationContext; key: OrganizationApiKey }

type Op<N extends OrganizationOperationName> = OrganizationApi[N]
type ParamsOf<O> = O extends { params: infer P extends z.ZodRawShape } ? z.output<z.ZodObject<P>> : Record<string, never>
type QueryOf<O> = O extends { query: infer Q extends z.ZodType } ? z.output<Q> : Record<string, never>
type BodyOf<O> = O extends { body: infer B extends z.ZodType } ? z.output<B> : undefined
type ResultOf<O> = O extends { response: infer R extends z.ZodType } ? z.input<R> : void

export type OperationInput<N extends OrganizationOperationName> = { params: ParamsOf<Op<N>>; query: QueryOf<Op<N>>; body: BodyOf<Op<N>> }

type Handler<N extends OrganizationOperationName> = (call: OrganizationApiCall, input: OperationInput<N>) => Promise<ResultOf<Op<N>>>

// A refusal a service folds into its result, thrown the way every other one is.
function settled(change: { ok: true } | ActionFailure | { ok: false; code: ErrorCode } | { ok: false; error: string }): void {
    if (change.ok) return
    if ('code' in change && change.code) throw new AppError(change.code, 'params' in change ? change.params : undefined)
    throw new Error('error' in change ? change.error : 'The change failed')
}

async function organizationView(ctx: OrganizationContext): Promise<OrganizationView> {
    const { organization } = ctx
    const [used, balanceMicros] = await Promise.all([countActiveWorkspaces(ctx.supabase, organization.id), reserveBalanceMicros(ctx.supabase, organization.id)])
    return {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        status: organization.status === 'active' ? 'active' : 'suspended',
        brand: {
            name: organization.name,
            color: organization.color,
            iconUrl: organization.icon_url,
            supportEmail: organization.support_email,
            docsUrl: organization.docs_url,
            termsUrl: organization.terms_url,
            privacyUrl: organization.privacy_url,
            billingUrl: organization.billing_url,
            theme: storedTheme(organization.theme),
        },
        workspaces: { used, max: organization.max_workspaces },
        credit: { balanceMicros },
    }
}

// A setup whose task died without ending it (killed, never started) reads as failed once nothing has
// been written to it for longer than the task can last.
function setupOf(value: unknown): WorkspaceSetup | null {
    const parsed = workspaceSetupSchema.safeParse(value)
    if (!parsed.success) return null
    const setup = parsed.data
    const ended = setup.status === 'ready' || setup.status === 'failed'
    return !ended && Date.now() - Date.parse(setup.updatedAt) > SETUP_STALE_AFTER_MS ? stoppedSetup(setup) : setup
}

function workspaceView(row: OrganizationWorkspaceRow, summary: OrganizationWorkspaceSummary): OrganizationWorkspace {
    return {
        id: row.id,
        name: row.name,
        externalId: row.external_id,
        locale: row.locale,
        status: summary.status,
        machine: summary.machine,
        machineSize: parseMachineSize(row.machine_size),
        createdAt: row.created_at,
        lastActiveAt: row.last_active_at,
        memberCount: summary.memberCount,
        coworkerCount: summary.coworkerCount,
        credit: { usedMicros: summary.usedMicros, leftMicros: summary.leftMicros, given: summary.creditGiven },
        setup: setupOf(row.organization_setup),
    }
}

async function readWorkspace(ctx: OrganizationContext, workspaceId: number): Promise<OrganizationWorkspace> {
    const row = await requireOrganizationWorkspace(ctx, workspaceId)
    const [summary] = await summarizeOrganizationWorkspaces(ctx.supabase, ctx.organization.id, [row])
    return workspaceView(row, summary)
}

async function invitationUrl(ctx: OrganizationContext, workspaceId: number, email: string): Promise<string | null> {
    return pendingInvitationUrl(ctx, workspaceId, email).catch(() => null)
}

// Read again right before each write: the library in `ctx` is as old as the request, and an upload
// takes long enough for another call to change it meanwhile.
const freshLibrary = (ctx: OrganizationContext) => readCoworkerImageLibrary(ctx.supabase, ctx.organization.id)
const imageFile = ({ data, contentType }: { data: string; contentType: string }) => ({ bytes: new Uint8Array(Buffer.from(data, 'base64')), type: contentType })

function libraryImage(library: OrganizationCoworkerImage[], imageId: string) {
    const image = library.find(candidate => candidate.id === imageId)
    if (!image) throw new AppError('coworkerImageNotFound')
    return image
}

const coworkerTool = (call: OrganizationApiCall, workspaceId: number, name: string, args: Record<string, unknown>) => runAccountTool(call.ctx, call.key.access, workspaceId, name, args) as Promise<Record<string, unknown>>

// The API answers what its schema says, without the catalogue the console draws the section with.
function workspaceModelsView({ settings, keyHint, keyError, spentThisMonthUsd }: WorkspaceModelsView) {
    return { settings, keyHint, keyError, spentThisMonthUsd }
}

export const ORGANIZATION_HANDLERS: { [N in OrganizationOperationName]: Handler<N> } = {
    getOrganization: async ({ ctx }) => organizationView(ctx),

    updateOrganizationBrand: async ({ ctx }, { body }) => {
        const { theme, ...sent } = body
        if (Object.keys(sent).length > 0) {
            const fields = brandSettingsOf(ctx.organization).fields
            await saveOrganizationBrand(ctx, { ...fields, ...Object.fromEntries(Object.entries(sent).map(([field, value]) => [field, value ?? ''])) })
        }
        if (theme !== undefined) await saveOrganizationTheme(ctx, theme ?? EMPTY_THEME)
        const { data: organization, error } = await readOrganization(ctx.supabase, ctx.organization.id)
        if (error || !organization) throw new Error(error?.message ?? 'The organization could not be read')
        return organizationView({ ...ctx, organization })
    },

    // `chiefOfStaffImageUrl` stays in the answer for the clients written against it: there is no Chief of Staff to picture.
    listCoworkerImages: async ({ ctx }) => ({ images: parseCoworkerImageLibrary(ctx.organization.coworker_images), chiefOfStaffImageUrl: null }),
    addCoworkerImage: async ({ ctx }, { body }) => {
        if ((await freshLibrary(ctx)).length >= COWORKER_IMAGE_LIMIT) throw new AppError('coworkerImageLimit', { max: COWORKER_IMAGE_LIMIT })
        const image = { id: randomUuid(), name: body.name, url: await hostCoworkerImage(ctx.supabase, ctx.organization.id, 'library', imageFile(body)) }
        await writeCoworkerImageLibrary(ctx.supabase, ctx.organization.id, [...(await freshLibrary(ctx)), image])
        return image
    },
    renameCoworkerImage: async ({ ctx }, { params, body }) => {
        const library = await freshLibrary(ctx)
        const renamed = { ...libraryImage(library, params.imageId), name: body.name }
        await writeCoworkerImageLibrary(
            ctx.supabase,
            ctx.organization.id,
            library.map(image => (image.id === renamed.id ? renamed : image)),
        )
        return renamed
    },
    removeCoworkerImage: async ({ ctx }, { params }) => {
        const library = await freshLibrary(ctx)
        libraryImage(library, params.imageId)
        await writeCoworkerImageLibrary(
            ctx.supabase,
            ctx.organization.id,
            library.filter(image => image.id !== params.imageId),
        )
    },
    // Deprecated: a workspace an organization runs has no Chief of Staff. Still accepted, and changes nothing.
    setChiefOfStaffImage: async ({ ctx }) => ({ images: await freshLibrary(ctx), chiefOfStaffImageUrl: null }),

    listWorkspaces: async ({ ctx }, { query }) => {
        const rows = (await readOrganizationWorkspaces(ctx)).filter(row => (query.externalId === undefined || row.external_id === query.externalId) && (query.status === undefined || organizationWorkspaceStatus(row) === query.status))
        let start = 0
        if (query.cursor !== undefined) {
            const after = rows.findIndex(row => String(row.id) === query.cursor)
            if (after < 0) throw new OrganizationApiFailure(400, 'invalid_request', 'This cursor does not name a workspace of the list: start again without it.')
            start = after + 1
        }
        const page = rows.slice(start, start + query.limit)
        const summaries = await summarizeOrganizationWorkspaces(ctx.supabase, ctx.organization.id, page)
        const more = start + query.limit < rows.length
        return { data: page.map((row, index) => workspaceView(row, summaries[index])), nextCursor: more && page.length > 0 ? String(page[page.length - 1].id) : null }
    },

    createWorkspace: async ({ ctx }, { body }) => {
        // Models of its own spend the organization's money, as on the Models page: an owner's key, and
        // checked against the catalogue before anything is made.
        const models = body.models ? await checkWorkspaceModelSettings(ctx, body.models) : null
        const created = await createOrganizationWorkspaceFor(ctx, { name: body.name, locale: body.locale, externalId: body.externalId ?? null, members: body.members }, body.credits ? { credits: body.credits, requestId: randomUuid() } : null)
        if (!created.replayed && models) await saveWorkspaceModels(ctx, created.workspaceId, { settings: models })
        if (!created.replayed && (body.boxes.length > 0 || body.coworkers.length > 0 || body.templates.length > 0)) await startWorkspaceSetup(ctx, created.workspaceId, { boxes: body.boxes, coworkers: body.coworkers, templates: body.templates })
        const members = await Promise.all(created.invited.map(async email => ({ email, inviteUrl: await invitationUrl(ctx, created.workspaceId, email) })))
        return { workspace: await readWorkspace(ctx, created.workspaceId), members, replayed: created.replayed, creditMoved: !created.creditFailed }
    },

    getWorkspace: async ({ ctx }, { params }) => readWorkspace(ctx, params.workspaceId),

    updateWorkspace: async ({ ctx }, { params, body }) => {
        await updateOrganizationWorkspaceDetails(ctx, params.workspaceId, body)
        return readWorkspace(ctx, params.workspaceId)
    },

    archiveWorkspace: async ({ ctx }, { params }) => {
        await archiveOrganizationWorkspace(ctx, params.workspaceId)
        return readWorkspace(ctx, params.workspaceId)
    },

    restoreWorkspace: async ({ ctx }, { params }) => {
        await restoreOrganizationWorkspace(ctx, params.workspaceId)
        return readWorkspace(ctx, params.workspaceId)
    },

    resizeWorkspace: async ({ ctx }, { params, body }) => {
        await resizeOrganizationWorkspace(ctx, params.workspaceId, body.size, randomUuid())
        return readWorkspace(ctx, params.workspaceId)
    },

    deleteWorkspace: async ({ ctx }, { params }) => {
        await deleteOrganizationWorkspace(ctx, params.workspaceId)
    },

    listWorkspaceMembers: async ({ ctx }, { params }) => {
        const { members, invites } = await listOrganizationWorkspaceMembers(ctx, params.workspaceId)
        return {
            members: members.map(({ userId, email, name, role, boxScope }) => ({ userId, email, name, role, boxScope })),
            invitations: invites.map(({ id, email, role, boxScope, createdAt }) => ({ id, email, role, boxScope, createdAt })),
        }
    },

    addWorkspaceMember: async ({ ctx }, { params, body }) => {
        settled(await inviteOrganizationWorkspaceMember(ctx, params.workspaceId, body.email, body.role, body.boxScope, { notify: body.notify }))
        return { email: body.email, inviteUrl: await invitationUrl(ctx, params.workspaceId, body.email) }
    },

    updateWorkspaceMember: async ({ ctx }, { params, body }) => {
        await requireOrganizationWorkspace(ctx, params.workspaceId)
        // Refused before the role is written, so a refusal leaves the member as they were.
        if (body.role === 'admin' && body.boxScope !== undefined) throw new AppError('adminsReachEveryBox')
        if (body.role !== undefined) settled(await setOrganizationWorkspaceMemberRole(ctx, params.workspaceId, params.userId, body.role))
        if (body.boxScope !== undefined) settled(await changeMemberBoxScope(ctx.supabase, params.workspaceId, params.userId, body.boxScope, BY_ORGANIZATION))
    },

    removeWorkspaceMember: async ({ ctx }, { params }) => {
        settled(await removeOrganizationWorkspaceMember(ctx, params.workspaceId, params.userId))
    },

    resendWorkspaceInvitation: async ({ ctx }, { params, query }) => {
        const result = await resendOrganizationWorkspaceInvitation(ctx, params.workspaceId, params.invitationId, { notify: query.notify })
        settled(result)
        const { invites } = await listOrganizationWorkspaceMembers(ctx, params.workspaceId)
        const email = invites.find(invite => invite.id === params.invitationId)?.email ?? ''
        return { email, inviteUrl: result.ok && result.inviteUrl ? result.inviteUrl : await invitationUrl(ctx, params.workspaceId, email) }
    },

    revokeWorkspaceInvitation: async ({ ctx }, { params }) => {
        settled(await revokeOrganizationWorkspaceInvitation(ctx, params.workspaceId, params.invitationId))
    },

    listBoxes: async ({ ctx }, { params }) => {
        await requireOrganizationWorkspace(ctx, params.workspaceId)
        const [{ data: spaces, error }, { data: agents, error: agentsError }] = await Promise.all([
            selectAll(ctx.supabase, 'spaces', ['id', 'name', 'created_at'] as const, { workspace_id: params.workspaceId }, { column: 'created_at', ascending: true }),
            selectAll(ctx.supabase, 'agents', ['space_id'] as const, { workspace_id: params.workspaceId, kind: 'coworker' }),
        ])
        if (error ?? agentsError) throw new Error((error ?? agentsError)?.message)
        const counts = Map.groupBy(agents ?? [], agent => agent.space_id)
        return { boxes: (spaces ?? []).map(space => ({ id: space.id, name: space.name ?? 'Box', coworkerCount: counts.get(space.id)?.length ?? 0, createdAt: space.created_at })) }
    },

    createBoxes: async (call, { params, body }) => coworkerTool(call, params.workspaceId, 'create_boxes', { names: body.names }),
    renameBox: async (call, { params, body }) => coworkerTool(call, params.workspaceId, 'rename_box', { spaceId: params.boxId, name: body.name }),
    deleteBox: async (call, { params }) => coworkerTool(call, params.workspaceId, 'delete_box', { spaceId: params.boxId, confirm: true }),

    listBoxMembers: async ({ ctx }, { params }) => {
        await requireOrganizationWorkspace(ctx, params.workspaceId)
        const grants = await listSpaceGrants(ctx.supabase, params.workspaceId, params.boxId)
        if (!grants) throw new AuthorizationError('boxNotFound')
        return { members: grants }
    },

    setBoxMemberAccess: async ({ ctx }, { params, body }) => {
        await requireOrganizationWorkspace(ctx, params.workspaceId)
        if (body.access === 'none') settled(await revokeSpaceAccess(ctx.supabase, params.workspaceId, params.boxId, params.userId, BY_ORGANIZATION))
        else settled(await grantSpaceAccess(ctx.supabase, { workspaceId: params.workspaceId, spaceId: params.boxId, grantor: ctx.userId, by: BY_ORGANIZATION }, [params.userId], body.access))
    },

    listCoworkers: async (call, { params, query }) => coworkerTool(call, params.workspaceId, 'list_agents', query.spaceId ? { spaceId: query.spaceId } : {}),
    getCoworker: async (call, { params }) => coworkerTool(call, params.workspaceId, 'get_agent', { agentId: params.coworkerId }),
    createCoworker: async (call, { params, body }) => coworkerTool(call, params.workspaceId, 'create_agent', body),
    updateCoworker: async (call, { params, body }) => coworkerTool(call, params.workspaceId, 'update_agent', { ...body, agentId: params.coworkerId }),
    deleteCoworker: async (call, { params }) => coworkerTool(call, params.workspaceId, 'delete_agent', { agentId: params.coworkerId, confirm: true }),

    listTemplates: async ({ ctx }) => ({ data: (await listOrganizationTemplates(ctx)).map(toApiTemplate) }),

    getTemplate: async ({ ctx }, { params }) => toApiTemplate(await loadOrganizationTemplate(ctx, params.templateId)),

    createTemplate: async ({ ctx }, { body }) => {
        const { coworkerIds, workspaceId, ...template } = body
        return toApiTemplate(await createOrganizationTemplate(ctx, { ...template, capture: { workspaceId, coworkerIds } }))
    },

    captureTemplate: async ({ ctx }, { params, body }) => toApiTemplate(await recaptureOrganizationTemplate(ctx, params.templateId, body)),

    updateTemplate: async ({ ctx }, { params, body }) => toApiTemplate(await updateOrganizationTemplate(ctx, params.templateId, body)),

    deleteTemplate: async ({ ctx }, { params }) => {
        await deleteOrganizationTemplate(ctx, params.templateId)
    },

    installTemplates: async ({ ctx }, { params, body }) => ({ installed: await installOrganizationTemplates(ctx, params.workspaceId, body.templates) }),

    listWorkspaceTools: async ({ ctx, key }, { params }) => {
        await requireOrganizationWorkspace(ctx, params.workspaceId)
        const reach = keyReachOf(key.access)
        return { tools: WORKSPACE_TOOL_DEFS.filter(def => keyAllows(reach, def.name)).map(def => ({ name: def.name, description: def.description, access: workspaceToolAccess(def.name), inputSchema: { ...def.inputSchema } })) }
    },

    runWorkspaceTool: async (call, { params, body }) => {
        await requireOrganizationWorkspace(call.ctx, params.workspaceId)
        return coworkerTool(call, params.workspaceId, params.tool, body)
    },

    getCredit: async ({ ctx }, { query }) => {
        const before = query.cursor === undefined ? undefined : Number(query.cursor)
        if (before !== undefined && !(Number.isInteger(before) && before > 0)) throw new OrganizationApiFailure(400, 'invalid_request', 'This cursor is not one the API gave: start again without it.')
        const credit = await loadOrganizationCredit(ctx, before)
        return {
            balanceMicros: credit.balanceMicros,
            movements: credit.movements.map(movement => ({ id: movement.id, kind: movement.kind, micros: movement.micros, balanceAfterMicros: movement.balanceAfter, workspaceId: movement.workspaceId, createdAt: movement.createdAt })),
            nextCursor: credit.nextBeforeSeq === null ? null : String(credit.nextBeforeSeq),
        }
    },

    allocateCredit: async ({ ctx }, { params, body }) => {
        await allocateOrganizationCredit(ctx, { workspaceId: params.workspaceId, ...body })
        return { balanceMicros: await reserveBalanceMicros(ctx.supabase, ctx.organization.id) }
    },

    takeBackCredit: async ({ ctx }, { params, body }) => {
        const micros = await takeBackOrganizationCredit(ctx, { workspaceId: params.workspaceId, ...body })
        return { micros, balanceMicros: await reserveBalanceMicros(ctx.supabase, ctx.organization.id) }
    },

    getUsage: async ({ ctx }) => {
        const rows = await readOrganizationWorkspaces(ctx)
        const summaries = await summarizeOrganizationWorkspaces(ctx.supabase, ctx.organization.id, rows)
        return { workspaces: summaries.map(summary => ({ workspaceId: summary.id, name: summary.name, usedMicros: summary.usedMicros, leftMicros: summary.leftMicros, spentPerDayMicros: summary.spentPerDayMicros })) }
    },

    getWorkspaceUsage: async ({ ctx }, { params }) => {
        await requireOrganizationWorkspace(ctx, params.workspaceId)
        const usage = await getCreditUsage(ctx.supabase, workspaceActor(params.workspaceId))
        return {
            period: usage.period,
            days: usage.days,
            bySource: usage.bySource.map(({ source, micros, calls }) => ({ kind: source.kind, source: source.kind === 'ai' ? source.tier : source.capability, micros, calls })),
            byCoworker: usage.byCoworker,
        }
    },

    getAccessDefaults: async ({ ctx }) => ({ settings: await loadOrganizationDefaults(ctx) }),
    updateAccessDefaults: async ({ ctx }, { body }) => ({ settings: await saveOrganizationDefaults(ctx, body.settings) }),
    getWorkspaceAccess: async ({ ctx }, { params }) => loadWorkspaceAccess(ctx, params.workspaceId),
    updateWorkspaceAccess: async ({ ctx }, { params, body }) => saveWorkspaceAccess(ctx, params.workspaceId, body.settings),

    getModels: async ({ ctx }) => loadOrganizationModels(ctx),
    updateModels: async ({ ctx }, { body }) => saveOrganizationModels(ctx, body),
    getWorkspaceModels: async ({ ctx }, { params }) => workspaceModelsView(await loadWorkspaceModels(ctx, params.workspaceId)),
    updateWorkspaceModels: async ({ ctx }, { params, body }) => workspaceModelsView(await saveWorkspaceModels(ctx, params.workspaceId, body)),

    listWebhooks: async ({ ctx }) => ({ webhooks: await listOrganizationWebhooks(ctx) }),
    createWebhook: async ({ ctx }, { body }) => createOrganizationWebhook(ctx, body),
    deleteWebhook: async ({ ctx }, { params }) => {
        await deleteOrganizationWebhook(ctx, params.webhookId)
    },

    listTeam: async ({ ctx }) => {
        const team = await listOrganizationTeam(ctx)
        return { members: team.members.map(({ userId, email, name, role }) => ({ userId, email, name, role })), invitations: team.invitations }
    },

    inviteTeamMember: async ({ ctx }, { body }) => {
        const { inviteUrl } = await inviteTeamMember(ctx, body.email, body.role)
        return { inviteUrl: inviteUrl ?? null }
    },

    revokeTeamInvitation: async ({ ctx }, { params }) => {
        await revokeTeamInvitation(ctx, params.invitationId)
    },

    removeTeamMember: async ({ ctx }, { params }) => {
        await removeTeamMember(ctx, params.userId)
    },
}
