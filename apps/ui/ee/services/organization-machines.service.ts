import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { applyMachineSize } from '@rerun/cloud/engines'
import { INCLUDED_MACHINE_SIZE, PAID_MACHINE_SIZES, compareMachineSizes, machinePriceCents, parseMachineSize, type MachineSize, type PaidMachineSize } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'
import { assertSubscriptionEditable, organizationSubscription, runningWorkspaces, setOrganizationItems, type RunningWorkspace, type WantedItem } from '@/ee/lib/billing/organization-items'
import { machinePriceId, machineSizeForPriceId } from '@/ee/lib/billing/stripe'
import { MACHINE_ITEM_KIND } from '@/ee/lib/billing/white-label'
import { assertMachineHolds } from '@/ee/services/billing/plan-change'
import { AppError } from '@/lib/i18n/action-error'

import { requireOrganizationWorkspace, type OrganizationContext } from './organization-context.service'

// The size of the machine each workspace of an organization runs on, chosen by the organization from its
// console or its API. The organization pays for it on its white label subscription: one item per paid
// size, whose quantity is how many of its running workspaces have it, at the price a plan pays.

type Client = SupabaseClient<Database>
type WorkspaceUpdate = Database['public']['Tables']['workspaces']['Update']

export type MachineCounts = Record<PaidMachineSize, number>

function countMachines(workspaces: RunningWorkspace[]): MachineCounts {
    const counts = Object.fromEntries(PAID_MACHINE_SIZES.map(size => [size, 0])) as MachineCounts
    for (const workspace of workspaces) {
        const size = parseMachineSize(workspace.machine_size)
        if (size !== INCLUDED_MACHINE_SIZE) counts[size] += 1
    }
    return counts
}

export async function machineCountsOf(supabase: Client, organizationId: string): Promise<MachineCounts> {
    return countMachines(await runningWorkspaces(supabase, organizationId))
}

export function machineItemsFor(counts: MachineCounts): WantedItem[] {
    return PAID_MACHINE_SIZES.map(size => ({
        price: () => machinePriceId(size, 'monthly'),
        kind: MACHINE_ITEM_KIND,
        quantity: counts[size],
        matches: item => machineSizeForPriceId(item.price?.id) === size,
    }))
}

// What the organization pays a month for the larger machines, for its Billing page.
export async function machinesMonthlyCents(supabase: Client, organizationId: string): Promise<number> {
    const counts = await machineCountsOf(supabase, organizationId)
    return PAID_MACHINE_SIZES.reduce((sum, size) => sum + counts[size] * machinePriceCents(size), 0)
}

// Stripe first: a card that declines leaves the machine as it was. A larger machine grows in place, a
// smaller one moves to a fresh machine, both at once (the resize-engine task). A larger size is charged
// now for the difference, the unused time of the smaller one paying toward it. Unlike a plan, a smaller
// size is not held until the renewal: the organization is not credited, it pays less from its next bill.
export async function resizeOrganizationWorkspace(ctx: OrganizationContext, workspaceId: number, size: MachineSize, requestId: string): Promise<void> {
    if (ctx.organization.status !== 'active') throw new AppError('organizationSuspended')
    const workspace = await requireOrganizationWorkspace(ctx, workspaceId)
    if (workspace.organization_archived_at) throw new AppError('workspaceArchived')
    const current = parseMachineSize(workspace.machine_size)
    // The same size again only asks once more for the machine to reach it: a resize whose task never
    // started is retried this way, nothing is billed.
    if (size === current) return applyMachineSize(workspaceId)
    const grows = compareMachineSizes(size, current) > 0
    if (!grows) await assertMachineHolds(workspaceId, { machineSize: size, storagePacks: workspace.storage_packs })

    const subscription = await organizationSubscription(ctx.supabase, ctx.organization.id)
    if (subscription) {
        assertSubscriptionEditable(subscription)
        const workspaces = await runningWorkspaces(ctx.supabase, ctx.organization.id)
        const counts = countMachines(workspaces.map(each => (each.id === workspaceId ? { ...each, machine_size: size } : each)))
        await setOrganizationItems(subscription, machineItemsFor(counts), { charge: grows, prorate: grows, idempotencyKey: `machine-${requestId}` })
    }
    const { error } = await ctx.supabase.from('workspaces').update<WorkspaceUpdate>({ machine_size: size }).eq('id', workspaceId).eq('organization_id', ctx.organization.id)
    if (error) throw new Error(error.message)
    await applyMachineSize(workspaceId)
}
