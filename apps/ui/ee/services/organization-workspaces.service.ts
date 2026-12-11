import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'

import { reconcileAgentActivation, wakePlanLimitedAgents } from '@/app/api/_services/agent-activation.service'
import { inviteMember, isEmailAddress } from '@/app/api/_services/members.service'
import type { BoxScope, WorkspaceRole } from '@/app/api/_auth/ownership'
import { assertMachineIdle, removeWorkspaceRows, shutDownWorkspace } from '@/app/api/_services/workspace-deletion.service'
import { readMachineSaturationView } from '@/app/api/_services/machine-saturation.service'
import type { Database } from '@/app/api/database.types'
import { selectWorkspaceMembers } from '@/app/api/_auth/workspace-members'
import { spentPerDay } from '@/ee/lib/billing/credit-usage'
import { addOneMonth } from '@/ee/lib/billing/cancel-flow'
import { ORGANIZATION_PLAN_SLUG, organizationLimitsToColumns } from '@/ee/lib/billing/plans'
import { organizationMachineState, organizationWorkspaceStatus, type OrganizationMachineState, type OrganizationWorkspaceStatus } from '@/ee/lib/organizations/workspace-state'
import { readOrganization, readOrganizationWorkspaces, requireOrganizationWorkspace, type OrganizationContext, type OrganizationWorkspaceRow } from '@/ee/services/organization-context.service'
import { batchesOf } from '@/ee/lib/organizations/batches'
import { allocateOrganizationCredit, allocatedMicrosByWorkspace, returnAllocatedCredit } from '@/ee/services/organization-credit.service'
import { pendingInvitationUrl } from '@/ee/services/organization-members.service'
import { resyncOrganizationItems } from '@/ee/services/organization-items.service'
import { remainingMicros } from '@/ee/services/rerunBudget.service'
import { randomBlob } from '@/lib/blobs/catalog'
import { ensureForemanAgentRow } from '@/lib/foreman/agent-row'
import { AppError } from '@/lib/i18n/action-error'
import { WORKSPACE_NAME_MAX } from '@/lib/naming/workspace-name'
import { readWorkspaceLogo } from '@/lib/workspace/read-logo'
import { selectAll, selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { requestAgentActivationSync } from '@/trigger/sync-agent-activation'
import { archiveOrganizationMachine, readOrganizationMachine, readOrganizationMachines, restartOrganizationMachine, restoreOrganizationMachine, type OrganizationMachine } from '@rerun/cloud/organizations.server'
import { readMachine } from '@rerun/cloud/engines'
import { isMachineResizing, machineDiskGib, parseCoworkerLook, parseMachineSize, type CoworkerLook, type MachineReading, type MachineSaturationRecap, type MachineSize } from '@rerun/contracts'
import { DEFAULT_LOCALE, isStableLocale } from '@rerun/i18n'

type Client = SupabaseClient<Database>
type WorkspaceInsert = Database['public']['Tables']['workspaces']['Insert']
type WorkspaceUpdate = Database['public']['Tables']['workspaces']['Update']

export type OrganizationWorkspaceSummary = {
    id: number
    name: string | null
    iconUrl: string | null
    status: OrganizationWorkspaceStatus
    createdAt: string
    lastActiveAt: string | null
    memberCount: number
    coworkerCount: number
    // The first ones, enough to draw its board.
    coworkers: OrganizationCoworker[]
    // The invitation of its admin, until someone joins.
    pendingAdmin: { invitationId: string; email: string; expired: boolean } | null
    // Spent since its month began, and what it can still spend.
    usedMicros: number
    leftMicros: number
    // False for one its organization never gave credit (or took it all back unspent): it runs on its
    // people's own AI, so an empty balance is not a workspace out of credit.
    creditGiven: boolean
    spentPerDayMicros: number
    machine: OrganizationMachineState
    diskPercent: number | null
}

export type OrganizationCoworker = { id: string; name: string; look: CoworkerLook | null; status: 'idle' | 'working' | 'offline' }

const BOARD_COWORKERS = 8
const AGENTS_PER_READ = 100

function countBy(rows: { workspace_id: number }[]): Map<number, number> {
    const counts = new Map<number, number>()
    for (const { workspace_id } of rows) counts.set(workspace_id, (counts.get(workspace_id) ?? 0) + 1)
    return counts
}

// The counter is reset by the first call of a new month, so a workspace that went quiet still carries
// the spending of an older one.
function usedThisMonth(workspace: OrganizationWorkspaceRow, now: Date): number {
    if (workspace.rerun_period_anchor && addOneMonth(new Date(workspace.rerun_period_anchor)) <= now) return 0
    return workspace.rerun_used_micros
}

async function workingAmong(supabase: Client, agentIds: string[]): Promise<Set<string>> {
    const reads = await Promise.all(Array.from({ length: Math.ceil(agentIds.length / AGENTS_PER_READ) }, (_, index) => selectAll(supabase, 'sessions', ['agent_id'] as const, { agent_id: agentIds.slice(index * AGENTS_PER_READ, (index + 1) * AGENTS_PER_READ), status: 'working' })))
    return new Set(reads.flatMap(({ data }) => (data ?? []).map(session => session.agent_id)))
}

export async function summarizeOrganizationWorkspaces(supabase: Client, organizationId: string, workspaces: OrganizationWorkspaceRow[]): Promise<OrganizationWorkspaceSummary[]> {
    const machinesRead = readOrganizationMachines(workspaces.map(workspace => workspace.id)).catch(err => {
        console.error('[organizations] could not read the machines', err)
        return new Map<number, OrganizationMachine>()
    })
    const [batches, allocated] = await Promise.all([
        Promise.all(
            batchesOf(workspaces.map(workspace => workspace.id)).map(ids =>
                Promise.all([
                    selectWorkspaceMembers(supabase, ['workspace_id'] as const, { workspace_id: ids }),
                    selectAll(supabase, 'agents', ['id', 'workspace_id', 'name', 'look', 'disabled_at'] as const, { workspace_id: ids, kind: 'coworker' }, { column: 'created_at', ascending: true }),
                    selectAll(supabase, 'engine_pool', ['claimed_by_workspace_id', 'status', 'provider_server_id'] as const, { claimed_by_workspace_id: ids }),
                    selectAll(supabase, 'workspace_archives', ['workspace_id', 'status'] as const, { workspace_id: ids }, { column: 'created_at', ascending: true }),
                    selectAll(supabase, 'workspace_invitations', ['id', 'workspace_id', 'email', 'expires_at'] as const, { workspace_id: ids, status: 'pending', role: 'admin' }, { column: 'created_at', ascending: true }),
                ]),
            ),
        ),
        allocatedMicrosByWorkspace(supabase, organizationId, workspaces.map(workspace => workspace.id)),
    ])
    const members = countBy(batches.flatMap(([rows]) => rows.data ?? []))
    const agents = Map.groupBy(batches.flatMap(([, rows]) => rows.data ?? []), agent => agent.workspace_id)
    const invitations = Map.groupBy(batches.flatMap(([, , , , rows]) => rows.data ?? []), invitation => invitation.workspace_id)
    const shown = new Map([...agents].map(([id, rows]) => [id, rows.slice(0, BOARD_COWORKERS)]))
    const working = await workingAmong(supabase, [...shown.values()].flat().flatMap(agent => (agent.disabled_at ? [] : agent.id)))
    const machines = await machinesRead
    const instances = new Map(batches.flatMap(([, , rows]) => rows.data ?? []).map(row => [row.claimed_by_workspace_id, row]))
    const archives = new Map(batches.flatMap(([, , , rows]) => rows.data ?? []).map(row => [row.workspace_id, row.status]))

    const now = new Date()
    return workspaces.map(workspace => {
        const status = organizationWorkspaceStatus(workspace)
        const usedMicros = usedThisMonth(workspace, now)
        const invitation = invitations.get(workspace.id)?.at(-1)
        const disk = machines.get(workspace.id)?.disk
        const leftMicros = remainingMicros({ budgetMicros: workspace.rerun_budget_micros, usedMicros, topupMicros: workspace.rerun_topup_micros })
        return {
            id: workspace.id,
            name: workspace.name,
            iconUrl: workspace.icon_url,
            status,
            createdAt: workspace.created_at,
            lastActiveAt: workspace.last_active_at,
            memberCount: members.get(workspace.id) ?? 0,
            coworkerCount: agents.get(workspace.id)?.length ?? 0,
            coworkers: (shown.get(workspace.id) ?? []).map(({ id, name, look, disabled_at }) => ({ id, name, look: parseCoworkerLook(look), status: disabled_at ? 'offline' : working.has(id) ? 'working' : 'idle' })),
            pendingAdmin: members.has(workspace.id) || !invitation ? null : { invitationId: invitation.id, email: invitation.email, expired: new Date(invitation.expires_at) < now },
            usedMicros,
            leftMicros,
            creditGiven: leftMicros > 0 || usedMicros > 0 || (allocated.get(workspace.id) ?? 0) > 0,
            spentPerDayMicros: workspace.rerun_period_anchor ? spentPerDay(usedMicros, new Date(workspace.rerun_period_anchor), now) : 0,
            diskPercent: disk ? Math.round((disk.usedMb / disk.totalMb) * 100) : null,
            machine: organizationMachineState({ status, boxesArchivedAt: workspace.boxes_archived_at, instance: instances.get(workspace.id) ?? null, archiveStatus: archives.get(workspace.id) ?? null }),
        }
    })
}

export async function listOrganizationWorkspaces(ctx: OrganizationContext): Promise<OrganizationWorkspaceSummary[]> {
    return summarizeOrganizationWorkspaces(ctx.supabase, ctx.organization.id, await readOrganizationWorkspaces(ctx))
}

// The size its organization pays for, what the machine runs on and holds right now, and the minutes
// of each of the last 24 hours it was full. `reading` is null until the machine has run.
type OrganizationMachineSizing = { size: MachineSize; storagePacks: number; giftedStorageGib: number; resizing: boolean; reading: MachineReading | null; saturation: MachineSaturationRecap | null }

export type OrganizationWorkspaceDetail = OrganizationWorkspaceSummary & { locale: string; hardware: OrganizationMachine | null; sizing: OrganizationMachineSizing }

type SizedWorkspace = Pick<OrganizationWorkspaceRow, 'id' | 'machine_size' | 'storage_packs' | 'gifted_storage_gib' | 'boxes_archived_at' | 'boxes_disabled_at'>

async function readMachineSizing(workspace: SizedWorkspace): Promise<OrganizationMachineSizing> {
    const size = parseMachineSize(workspace.machine_size)
    const unread = (what: string) => (err: unknown) => {
        console.error(`[organizations] could not read the ${what} of workspace ${workspace.id}`, err)
        return null
    }
    const [reading, saturation] = await Promise.all([readMachine(workspace.id).catch(unread('machine')), readMachineSaturationView({ workspace }).then(view => view.recap, unread('saturation'))])
    return { size, storagePacks: workspace.storage_packs, giftedStorageGib: workspace.gifted_storage_gib, resizing: isMachineResizing(reading, size, machineDiskGib(size, workspace.storage_packs, workspace.gifted_storage_gib)), reading, saturation }
}

export async function loadOrganizationWorkspace(ctx: OrganizationContext, workspaceId: number): Promise<OrganizationWorkspaceDetail> {
    const workspace = await requireOrganizationWorkspace(ctx, workspaceId)
    const [[summary], hardware, sizing] = await Promise.all([summarizeOrganizationWorkspaces(ctx.supabase, ctx.organization.id, [workspace]), readOrganizationMachine(workspaceId), readMachineSizing(workspace)])
    return { ...summary, locale: workspace.locale, hardware, sizing }
}

function workspaceNameOf(raw: string): string {
    const name = raw.trim()
    if (!name) throw new AppError('nameRequired')
    if (name.length > WORKSPACE_NAME_MAX) throw new AppError('nameTooLong', { max: WORKSPACE_NAME_MAX })
    return name
}

function workspaceLocaleOf(raw: string | null | undefined): string | undefined {
    if (raw === null || raw === undefined || raw === '') return undefined
    if (!isStableLocale(raw)) throw new AppError('unknownLanguage')
    return raw
}

// What the organization's maximum holds: a workspace it archived pays for nothing.
export async function countActiveWorkspaces(supabase: Client, organizationId: string): Promise<number> {
    const { data, error } = await selectCount(supabase, 'workspaces', { organization_id: organizationId, organization_archived_at: { isNull: true } })
    if (error || data === null) throw new Error(error?.message ?? 'Could not count the workspaces')
    return data
}

export const limitReached = (max: number) => new AppError('organizationWorkspaceLimit', { max })

export type StartingCredit = { credits: number; requestId: string }
export type CreatedWorkspace = { workspaceId: number; inviteUrl?: string; creditFailed?: true }

export type NewWorkspaceMember = { email: string; role: WorkspaceRole; boxScope: BoxScope; notify: boolean }

export type NewOrganizationWorkspace = {
    name: string
    locale?: string | null
    // The partner's id for its client: a second creation with it answers the workspace already made.
    externalId?: string | null
    members: NewWorkspaceMember[]
    // The console's form, for the logo it carries (iconFile, logoFile or logoLink).
    logoForm?: FormData
}

export type CreatedOrganizationWorkspace = {
    workspaceId: number
    replayed: boolean
    invited: string[]
    creditFailed: boolean
}

const UNIQUE_VIOLATION = '23505'

async function workspaceOfExternalId(supabase: Client, organizationId: string, externalId: string): Promise<number | null> {
    const { data, error } = await selectMaybeSingle(supabase, 'workspaces', ['id'] as const, { organization_id: organizationId, external_id: externalId })
    if (error) throw new Error(error.message)
    return data?.id ?? null
}

// name, adminEmail, locale and the logo of a workspace form (iconFile, logoFile or logoLink): the
// console's creation, its admin told by email.
export async function createOrganizationWorkspace(ctx: OrganizationContext, formData: FormData, starting: StartingCredit | null = null): Promise<CreatedWorkspace> {
    const adminEmail = String(formData.get('adminEmail') ?? '').trim()
    if (!isEmailAddress(adminEmail)) throw new AppError('invalidEmailShort')
    const created = await createOrganizationWorkspaceFor(
        ctx,
        {
            name: String(formData.get('name') ?? ''),
            locale: formData.get('locale') === null ? undefined : String(formData.get('locale')),
            members: [{ email: adminEmail, role: 'admin', boxScope: 'all', notify: true }],
            logoForm: formData,
        },
        starting,
    )
    const inviteUrl = await pendingInvitationUrl(ctx, created.workspaceId, adminEmail).catch(() => null)
    return { workspaceId: created.workspaceId, ...(inviteUrl ? { inviteUrl } : {}), ...(created.creditFailed ? { creditFailed: true as const } : {}) }
}

// The workspace, the invitations of its first people, and the credit it starts with. A failure before
// the credit takes the workspace back; credit that could not be moved leaves it where it is, to be
// given again.
export async function createOrganizationWorkspaceFor(ctx: OrganizationContext, input: NewOrganizationWorkspace, starting: StartingCredit | null = null): Promise<CreatedOrganizationWorkspace> {
    const { supabase, organization } = ctx
    const name = workspaceNameOf(input.name)
    const locale = workspaceLocaleOf(input.locale)
    const externalId = input.externalId ?? null
    for (const member of input.members) if (!isEmailAddress(member.email.trim())) throw new AppError('invalidEmailShort')

    const replay = (workspaceId: number): CreatedOrganizationWorkspace => ({ workspaceId, replayed: true, invited: [], creditFailed: false })
    if (externalId) {
        const existing = await workspaceOfExternalId(supabase, organization.id, externalId)
        if (existing !== null) return replay(existing)
    }
    if ((await countActiveWorkspaces(supabase, organization.id)) >= organization.max_workspaces) throw limitReached(organization.max_workspaces)

    const { data: created, error } = await supabase
        .from('workspaces')
        .insert<WorkspaceInsert>({
            name,
            icon_url: randomBlob()?.url ?? null,
            plan: ORGANIZATION_PLAN_SLUG,
            subscription_status: 'active',
            ...organizationLimitsToColumns(),
            organization_id: organization.id,
            external_id: externalId,
            ...(locale ? { locale } : {}),
        })
        .select('id')
        .single()
    // Two creations with the same external id at once: the one that lost answers the other's.
    if (error?.code === UNIQUE_VIOLATION && externalId) {
        const existing = await workspaceOfExternalId(supabase, organization.id, externalId)
        if (existing !== null) return replay(existing)
    }
    if (error || !created) throw new AppError('createWorkspaceFailed')
    const workspaceId = created.id

    const invited: CreatedOrganizationWorkspace['invited'] = []
    try {
        await assertStillAllowed(supabase, organization.id)
        if (input.logoForm) {
            const logo = await readWorkspaceLogo(input.logoForm, workspaceId)
            if (!logo.ok) throw new AppError(logo.code ?? 'imageUnreadable', logo.params)
            if (logo.iconUrl) await updateWorkspace(supabase, workspaceId, { icon_url: logo.iconUrl })
        }

        const workspace = { id: workspaceId, name, max_seats: null }
        for (const member of input.members) {
            const invite = await inviteMember({ supabase, workspace, invitedBy: { userId: ctx.userId, email: null }, auditBy: { kind: 'organization' } }, member.email, member.boxScope, member.role, { notify: member.notify })
            if (!invite.ok) throw 'code' in invite ? new AppError(invite.code) : new Error(invite.error)
            invited.push(member.email.trim().toLowerCase())
        }

        // Never blocks the workspace: a row missing here is written the first time it is needed.
        await ensureForemanAgentRow(supabase, workspaceId).catch(err => console.error('[organizations] failed to write the Chief of Staff', err))
    } catch (err) {
        await supabase.from('workspaces').delete().eq('id', workspaceId).eq('organization_id', organization.id)
        throw err
    }

    const creditFailed = starting !== null && !(await startsWith(ctx, workspaceId, starting))
    return { workspaceId, replayed: false, invited, creditFailed }
}

export type WorkspaceDetailsChange = { name?: string; locale?: string; externalId?: string | null }

// A name, a language or the partner's id, each only when it is sent.
export async function updateOrganizationWorkspaceDetails(ctx: OrganizationContext, workspaceId: number, change: WorkspaceDetailsChange): Promise<void> {
    await requireOrganizationWorkspace(ctx, workspaceId)
    const update: WorkspaceUpdate = {
        ...(change.name !== undefined ? { name: workspaceNameOf(change.name) } : {}),
        ...(change.locale !== undefined ? { locale: workspaceLocaleOf(change.locale) ?? DEFAULT_LOCALE } : {}),
        ...(change.externalId !== undefined ? { external_id: change.externalId } : {}),
    }
    if (Object.keys(update).length === 0) return
    const { error } = await ctx.supabase.from('workspaces').update<WorkspaceUpdate>(update).eq('id', workspaceId).eq('organization_id', ctx.organization.id)
    if (error?.code === UNIQUE_VIOLATION) throw new AppError('externalIdTaken')
    if (error) throw new Error(error.message)
}

async function startsWith(ctx: OrganizationContext, workspaceId: number, starting: StartingCredit): Promise<boolean> {
    try {
        await allocateOrganizationCredit(ctx, { workspaceId, ...starting })
        return true
    } catch (err) {
        console.error('[organizations] a new workspace did not get the credit it starts with', workspaceId, err)
        return false
    }
}

// Two tabs, or two people, counted before either wrote: read again once the row is in, along with a
// suspension that landed in between.
export async function assertStillAllowed(supabase: Client, organizationId: string): Promise<void> {
    const [{ data: organization }, count] = await Promise.all([readOrganization(supabase, organizationId), countActiveWorkspaces(supabase, organizationId)])
    if (organization?.status !== 'active') throw new AppError('organizationSuspended')
    if (count > organization.max_workspaces) throw limitReached(organization.max_workspaces)
}

async function updateWorkspace(supabase: Client, workspaceId: number, update: WorkspaceUpdate): Promise<void> {
    const { error } = await supabase.from('workspaces').update<WorkspaceUpdate>(update).eq('id', workspaceId)
    if (error) throw new Error(error.message)
}

// Nothing is lost: the machine is archived, the coworkers and the Boxes stay.
export async function archiveOrganizationWorkspace(ctx: OrganizationContext, workspaceId: number): Promise<void> {
    await requireOrganizationWorkspace(ctx, workspaceId)
    await updateWorkspace(ctx.supabase, workspaceId, { subscription_status: 'canceled', organization_archived_at: new Date().toISOString() })
    await resyncOrganizationItems(ctx.supabase, ctx.organization.id)
    await stopRunning(workspaceId)
}

// Back among the workspaces the maximum counts, so only while there is room for it.
export async function restoreOrganizationWorkspace(ctx: OrganizationContext, workspaceId: number): Promise<void> {
    const { supabase, organization } = ctx
    const workspace = await requireOrganizationWorkspace(ctx, workspaceId)
    if (workspace.organization_archived_at && (await countActiveWorkspaces(supabase, organization.id)) >= organization.max_workspaces) throw limitReached(organization.max_workspaces)
    await updateWorkspace(supabase, workspaceId, { subscription_status: 'active', organization_archived_at: null })

    // A suspension, or another restore, that landed in between.
    try {
        await assertStillAllowed(supabase, organization.id)
    } catch (err) {
        await updateWorkspace(supabase, workspaceId, { subscription_status: 'canceled', organization_archived_at: workspace.organization_archived_at })
        throw err
    }
    await resyncOrganizationItems(supabase, organization.id)
    await startRunning(workspace)
}

async function stopRunning(workspaceId: number): Promise<void> {
    await requestAgentActivationSync(await reconcileAgentActivation(workspaceId))
    await archiveOrganizationMachine(workspaceId)
}

// An archived machine wakes its coworkers once it is back, and not before; one that had not been
// archived yet is woken here.
export async function startRunning(workspace: Pick<OrganizationWorkspaceRow, 'id' | 'boxes_archived_at'>): Promise<void> {
    if (!workspace.boxes_archived_at) {
        const { woken } = await wakePlanLimitedAgents(workspace.id)
        await requestAgentActivationSync(woken, { switchOn: true })
    }
    await restoreOrganizationMachine(workspace.id)
}

export async function restartOrganizationWorkspace(ctx: OrganizationContext, workspaceId: number): Promise<void> {
    const workspace = await requireOrganizationWorkspace(ctx, workspaceId)
    if (organizationWorkspaceStatus(workspace) !== 'active' || workspace.boxes_archived_at) throw new AppError('workspaceArchived')
    await assertMachineIdle(ctx.supabase, workspaceId)
    await restartOrganizationMachine(workspaceId)
}

// The workspace and everything it carries. Access is cut first, what bills and what costs goes before
// what is only rows, and a machine that resists stops there: the workspace stays in the console, to be
// deleted again.
export async function deleteOrganizationWorkspace(ctx: OrganizationContext, workspaceId: number): Promise<void> {
    const { supabase } = ctx
    const workspace = await requireOrganizationWorkspace(ctx, workspaceId)
    await assertMachineIdle(supabase, workspaceId)
    await updateWorkspace(supabase, workspaceId, { subscription_status: 'canceled', organization_archived_at: workspace.organization_archived_at ?? new Date().toISOString() })
    await resyncOrganizationItems(supabase, ctx.organization.id)

    await shutDownWorkspace(supabase, workspace)
    // After the machine, which could still have spent some.
    await returnAllocatedCredit(ctx, workspace)
    await removeWorkspaceRows(supabase, workspaceId, ctx.organization.id)
}

// Suspending an organization cuts every workspace off; resuming gives back the ones its team had not
// put away itself. Rerun's own decision, so neither asks who the caller is. Who suspended it is kept:
// the end of a subscription (`billing`) is lifted by a payment, Rerun's team (`rerun`) only by itself.
export async function suspendOrganization(supabase: Client, organizationId: string, by: 'rerun' | 'billing' = 'rerun'): Promise<void> {
    await setOrganizationStatus(supabase, organizationId, { status: 'suspended', suspended_by: by })
    for (const { id } of await switchWorkspaces(supabase, organizationId, 'canceled')) await stopRunning(id)
}

export async function resumeOrganization(supabase: Client, organizationId: string): Promise<void> {
    await setOrganizationStatus(supabase, organizationId, { status: 'active', suspended_by: null })
    for (const workspace of await switchWorkspaces(supabase, organizationId, 'active')) await startRunning(workspace)
}

async function setOrganizationStatus(supabase: Client, organizationId: string, status: { status: 'active'; suspended_by: null } | { status: 'suspended'; suspended_by: 'rerun' | 'billing' }): Promise<void> {
    const { error } = await supabase.from('organizations').update<Database['public']['Tables']['organizations']['Update']>(status).eq('id', organizationId)
    if (error) throw new Error(error.message)
}

async function switchWorkspaces(supabase: Client, organizationId: string, subscription_status: 'active' | 'canceled'): Promise<Pick<OrganizationWorkspaceRow, 'id' | 'boxes_archived_at'>[]> {
    const { data, error: readError } = await selectMany(supabase, 'workspaces', ['id', 'boxes_archived_at'] as const, { organization_id: organizationId, organization_archived_at: { isNull: true }, subscription_status: { neq: subscription_status } })
    if (readError) throw new Error(readError.message)
    const workspaces = data ?? []
    if (workspaces.length === 0) return []
    const { error } = await supabase
        .from('workspaces')
        .update<WorkspaceUpdate>({ subscription_status })
        .in('id', workspaces.map(workspace => workspace.id))
        .is('organization_archived_at', null)
    if (error) throw new Error(error.message)
    return workspaces
}
