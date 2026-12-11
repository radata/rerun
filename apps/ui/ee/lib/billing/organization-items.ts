import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type Stripe from 'stripe'

import type { Database } from '@/app/api/database.types'
import { stripe } from '@/ee/lib/billing/stripe'
import { AppError } from '@/lib/i18n/action-error'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

// What an organization adds to its white label subscription on top of its workspaces: the Pro app
// accounts it gives them (organization-pro-apps.service) and the larger machines it runs them on
// (organization-machines.service). One item per price, whose quantity is counted over the workspaces
// that run. An organization billed by hand has no subscription here: its team invoices the rest.

type Client = SupabaseClient<Database>

// The item one price should carry: `matches` finds it among the subscription's items, under any of the
// ids the price was configured with.
export type WantedItem = { price: () => string; kind: string; quantity: number; matches: (item: Stripe.SubscriptionItem) => boolean }

export async function organizationSubscription(supabase: Client, organizationId: string): Promise<Stripe.Subscription | null> {
    const { data, error } = await selectMaybeSingle(supabase, 'organizations', ['billing', 'stripe_subscription_id'] as const, { id: organizationId })
    if (error) throw new Error(error.message)
    if (data?.billing !== 'stripe') return null
    if (!data.stripe_subscription_id) throw new AppError('organizationSubscriptionMissing')
    return stripe.subscriptions.retrieve(data.stripe_subscription_id)
}

// A raise waiting on the bank, or a card that failed: the next change waits for it to settle.
export function assertSubscriptionEditable(subscription: Stripe.Subscription): void {
    if (subscription.status !== 'active' || subscription.pending_update) throw new AppError('organizationSubscriptionNotActive')
}

export type RunningWorkspace = Pick<Database['public']['Tables']['workspaces']['Row'], 'id' | 'machine_size'>

// The workspaces it pays add-ons for: the archived and deleted ones hold no machine to use them.
export async function runningWorkspaces(supabase: Client, organizationId: string): Promise<RunningWorkspace[]> {
    const { data, error } = await selectMany(supabase, 'workspaces', ['id', 'machine_size'] as const, { organization_id: organizationId, organization_archived_at: { isNull: true } })
    if (error) throw new Error(error.message)
    return data ?? []
}

function itemChange(subscription: Stripe.Subscription, wanted: WantedItem): Stripe.SubscriptionUpdateParams.Item {
    const item = subscription.items.data.find(wanted.matches)
    if (!item) return { price: wanted.price(), quantity: wanted.quantity, metadata: { kind: wanted.kind } }
    return wanted.quantity === 0 ? { id: item.id, deleted: true } : { id: item.id, quantity: wanted.quantity }
}

// Every item brought to its quantity. `charge`: a raise is billed now, prorated, and refused rather than
// left unpaid when the card declines, like a slot bought from a plan; otherwise the change lands on the
// next invoice. A cut is never credited, so it goes in a call of its own when a raise is charged, unless
// `prorate`: one item swapped for a dearer one, whose unused time pays toward the new one.
export async function setOrganizationItems(subscription: Stripe.Subscription, wanted: WantedItem[], { charge, prorate = false, idempotencyKey }: { charge: boolean; prorate?: boolean; idempotencyKey?: string }): Promise<void> {
    const raises: Stripe.SubscriptionUpdateParams.Item[] = []
    const cuts: Stripe.SubscriptionUpdateParams.Item[] = []
    for (const each of wanted) {
        const current = subscription.items.data.find(each.matches)?.quantity ?? 0
        if (each.quantity > current) raises.push(itemChange(subscription, each))
        else if (each.quantity < current) cuts.push(itemChange(subscription, each))
    }
    const key = (step: string) => (idempotencyKey ? { idempotencyKey: `${idempotencyKey}-${step}` } : undefined)
    if (!charge || raises.length === 0) {
        const items = [...cuts, ...raises]
        if (items.length > 0) await stripe.subscriptions.update(subscription.id, { items, proration_behavior: 'none' }, key('set'))
        return
    }
    try {
        await stripe.subscriptions.update(subscription.id, { items: prorate ? [...cuts, ...raises] : raises, proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' }, key('raise'))
    } catch (err) {
        if ((err as { type?: string } | null)?.type === 'StripeCardError') throw new AppError('chargeRefused')
        throw err
    }
    if (!prorate && cuts.length > 0) await stripe.subscriptions.update(subscription.id, { items: cuts, proration_behavior: 'none' }, key('cut'))
}
