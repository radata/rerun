import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { PLAN_PRICES_CENTS } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'
import { assertSubscriptionEditable, organizationSubscription, runningWorkspaces, setOrganizationItems, type WantedItem } from '@/ee/lib/billing/organization-items'
import { addonForPriceId, priceIdForAddon } from '@/ee/lib/billing/stripe'
import { PRO_APP_ITEM_KIND } from '@/ee/lib/billing/white-label'
import { targetAppStatus } from '@/lib/apps/status'
import { APP_ADDON_KEYS, ORGANIZATION_APP_SLUGS, SLOT_HOLDING_STATUSES, type OrganizationAppSlug } from '@/lib/apps/types'
import { AppError } from '@/lib/i18n/action-error'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

import { requireOrganizationWorkspace, type OrganizationContext } from './organization-context.service'

// The WhatsApp Pro, LinkedIn Pro and Slack Pro places an organization gives each of its workspaces, from the
// workspace's page of its console. The workspace connects up to what it was given
// (`workspace_apps.slots`, read by readSlotState); the organization pays for what it gives, one item
// per app on its white label subscription whose quantity is the sum over its running workspaces. An
// organization billed by hand writes nothing to Stripe: its team invoices the accounts with the rest.

type Client = SupabaseClient<Database>
type WorkspaceAppInsert = Database['public']['Tables']['workspace_apps']['Insert']
type WorkspaceAppUpdate = Database['public']['Tables']['workspace_apps']['Update']

export type ProAppSlots = Record<OrganizationAppSlug, number>

export type WorkspaceProAppLine = { slug: OrganizationAppSlug; slots: number; accounts: number; slotCents: number }

export type WorkspaceProAppsView = { apps: WorkspaceProAppLine[]; manual: boolean }

// The price of one place a month, the same as for the slots a plan sells.
function slotCentsOf(slug: OrganizationAppSlug): number {
    return PLAN_PRICES_CENTS.monthly[APP_ADDON_KEYS[slug]]
}

const NO_SLOTS = Object.fromEntries(ORGANIZATION_APP_SLUGS.map(slug => [slug, 0])) as ProAppSlots

function sumByApp<Row extends { app_slug: string }>(rows: Row[], amount: (row: Row) => number): ProAppSlots {
    const sums = { ...NO_SLOTS }
    for (const row of rows) {
        const slug = ORGANIZATION_APP_SLUGS.find(candidate => candidate === row.app_slug)
        if (slug) sums[slug] += amount(row)
    }
    return sums
}

async function slotsOf(supabase: Client, workspaceIds: number[]): Promise<ProAppSlots> {
    if (workspaceIds.length === 0) return { ...NO_SLOTS }
    const { data, error } = await selectMany(supabase, 'workspace_apps', ['app_slug', 'slots'] as const, { workspace_id: workspaceIds, app_slug: [...ORGANIZATION_APP_SLUGS] })
    if (error) throw new Error(error.message)
    return sumByApp(data ?? [], row => row.slots)
}

// The accounts that hold a place: the floor of what the workspace may be given.
async function accountsOf(supabase: Client, workspaceId: number): Promise<ProAppSlots> {
    const { data, error } = await selectMany(supabase, 'app_connections', ['app_slug'] as const, { workspace_id: workspaceId, app_slug: [...ORGANIZATION_APP_SLUGS], status: [...SLOT_HOLDING_STATUSES] })
    if (error) throw new Error(error.message)
    return sumByApp(data ?? [], () => 1)
}

async function runningWorkspaceIds(supabase: Client, organizationId: string): Promise<number[]> {
    return (await runningWorkspaces(supabase, organizationId)).map(row => row.id)
}

export async function loadWorkspaceProApps(ctx: OrganizationContext, workspaceId: number): Promise<WorkspaceProAppsView> {
    await requireOrganizationWorkspace(ctx, workspaceId)
    const [slots, accounts] = await Promise.all([slotsOf(ctx.supabase, [workspaceId]), accountsOf(ctx.supabase, workspaceId)])
    return {
        apps: ORGANIZATION_APP_SLUGS.map(slug => ({ slug, slots: slots[slug], accounts: accounts[slug], slotCents: slotCentsOf(slug) })),
        manual: ctx.organization.billing !== 'stripe',
    }
}

// What the organization gave over its running workspaces: the quantity of each app item it pays for.
export async function proAppSlotsOf(supabase: Client, organizationId: string): Promise<ProAppSlots> {
    return slotsOf(supabase, await runningWorkspaceIds(supabase, organizationId))
}

// What the organization pays a month for the accounts it gave, for its Billing page.
export async function proAppsMonthlyCents(supabase: Client, organizationId: string): Promise<number> {
    const slots = await proAppSlotsOf(supabase, organizationId)
    return ORGANIZATION_APP_SLUGS.reduce((sum, slug) => sum + slots[slug] * slotCentsOf(slug), 0)
}

// The item of each app, whose quantity is what the organization gave over its running workspaces.
export function proAppItemsFor(slots: ProAppSlots): WantedItem[] {
    return ORGANIZATION_APP_SLUGS.map(slug => ({
        price: () => priceIdForAddon(APP_ADDON_KEYS[slug]),
        kind: PRO_APP_ITEM_KIND,
        quantity: slots[slug],
        matches: item => addonForPriceId(item.price?.id) === APP_ADDON_KEYS[slug],
    }))
}

// A row that exists keeps its status, which follows the machine; a new one takes the workspace's.
async function writeSlots(supabase: Client, workspaceId: number, slots: ProAppSlots): Promise<void> {
    const [{ data: existing, error: appsError }, { data: workspace, error: workspaceError }] = await Promise.all([
        selectMany(supabase, 'workspace_apps', ['app_slug'] as const, { workspace_id: workspaceId, app_slug: [...ORGANIZATION_APP_SLUGS] }),
        selectMaybeSingle(supabase, 'workspaces', ['boxes_archived_at', 'boxes_deleted_at'] as const, { id: workspaceId }),
    ])
    if (appsError || workspaceError) throw new Error((appsError ?? workspaceError)?.message)
    const now = new Date().toISOString()
    for (const slug of ORGANIZATION_APP_SLUGS) {
        const { error } = existing?.some(row => row.app_slug === slug)
            ? await supabase.from('workspace_apps').update<WorkspaceAppUpdate>({ slots: slots[slug], updated_at: now }).eq('workspace_id', workspaceId).eq('app_slug', slug)
            : await supabase.from('workspace_apps').insert<WorkspaceAppInsert>({ workspace_id: workspaceId, app_slug: slug, slots: slots[slug], status: workspace ? targetAppStatus(workspace) : 'active' })
        if (error) throw new Error(error.message)
    }
}

// A workspace that joins an organization: the slots it bought on a plan of its own are not accounts
// the organization gave it, and would be billed to it.
export async function clearGivenSlots(supabase: Client, workspaceId: number): Promise<void> {
    const { error } = await supabase
        .from('workspace_apps')
        .update<WorkspaceAppUpdate>({ slots: 0, updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId)
        .in('app_slug', [...ORGANIZATION_APP_SLUGS])
    if (error) throw new Error(error.message)
}

// Stripe first: a card that declines leaves the workspace with what it had. A write that fails after it
// is caught up by the next save, which counts again from the rows.
export async function saveWorkspaceProApps(ctx: OrganizationContext, workspaceId: number, slots: ProAppSlots, requestId: string): Promise<WorkspaceProAppsView> {
    if (ctx.organization.status !== 'active') throw new AppError('organizationSuspended')
    const workspace = await requireOrganizationWorkspace(ctx, workspaceId)
    if (workspace.organization_archived_at) throw new AppError('workspaceArchived')
    const accounts = await accountsOf(ctx.supabase, workspaceId)
    if (ORGANIZATION_APP_SLUGS.some(slug => slots[slug] < accounts[slug])) throw new AppError('proAppsBelowAccounts')

    const subscription = await organizationSubscription(ctx.supabase, ctx.organization.id)
    if (subscription) {
        assertSubscriptionEditable(subscription)
        const others = (await runningWorkspaceIds(ctx.supabase, ctx.organization.id)).filter(id => id !== workspaceId)
        const othersSlots = await slotsOf(ctx.supabase, others)
        const quantities = Object.fromEntries(ORGANIZATION_APP_SLUGS.map(slug => [slug, othersSlots[slug] + slots[slug]])) as ProAppSlots
        await setOrganizationItems(subscription, proAppItemsFor(quantities), { charge: true, idempotencyKey: `pro-apps-${requestId}` })
    }
    await writeSlots(ctx.supabase, workspaceId, slots)
    return loadWorkspaceProApps(ctx, workspaceId)
}
