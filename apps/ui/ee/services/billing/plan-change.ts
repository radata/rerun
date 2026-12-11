import { ADDON_KEYS, INCLUDED_MACHINE_SIZE, type AddonQuantities, type BillingInterval, type MachineSize } from '@/ee/lib/billing/plans'
import { canEndTrialNow } from '@/ee/lib/billing/entitlement'
import { isTemplateSubscription, subscriptionPeriodEndIso } from '@/ee/lib/billing/marketplace'
import { isLifetimeAddonsSubscription } from '@/ee/lib/billing/lifetime-addons'
import { planItemChanges, withinHeldMachine, type PlanItemChange } from '@/ee/lib/billing/plan-items'
import { addonForPriceId, basePriceId, intervalOfItems, isBasePriceId, isLegacyPlanItemPriceId, machineOfItems, machinePriceId, machineSizeForPriceId, priceIdForAddon, quantitiesFromItems, stripe } from '@/ee/lib/billing/stripe'
import { fitsOnDisk, machineDiskGib } from '@rerun/contracts'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { SLOT_PAUSE_REASONS, subscriberTrialOpen } from '@/lib/apps/slots-sync'
import { APP_ADDON_KEYS, APP_SLUGS, SLOT_HOLDING_STATUSES } from '@/lib/apps/types'
import { APP_INFO } from '@/lib/apps/catalog'
import { AppError } from '@/lib/i18n/action-error'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { readMachine } from '@rerun/cloud/engines'
import type Stripe from 'stripe'
import { assertValidSelection, type FullPlanSelection, fullSelection, parsePlanSelection, planLineItems, type PlanSelection, selectionOfSubscription } from './selection'
import { requireEditablePlanSubscription, subscriptionHasPaymentMethod } from './subscription'

// A machine is only made smaller once what it holds fits on the smaller disk: the move at the renewal
// copies everything across. Read off the machine itself, so a disk the workspace filled since is seen.
// Only a change that pays for less disk than `items` do is judged: adding a slot to a workspace whose
// disk is full, or keeping its size, is never refused for it.
export async function assertMachineFits(workspaceId: number, target: { machineSize: MachineSize; storagePacks: number }, items: Stripe.SubscriptionItem[]): Promise<void> {
    if (machineDiskGib(target.machineSize, target.storagePacks) >= machineDiskGib(machineOfItems(items).size, quantitiesFromItems(items).quantities.storage_pack)) return
    await assertMachineHolds(workspaceId, target)
}

// What the machine holds today fits on the disk of `target`, with the storage the workspace was given.
export async function assertMachineHolds(workspaceId: number, target: { machineSize: MachineSize; storagePacks: number }): Promise<void> {
    const [machine, { data: workspace }] = await Promise.all([readMachine(workspaceId), selectMaybeSingle(createServiceRoleClient(), 'workspaces', ['gifted_storage_gib'] as const, { id: workspaceId })])
    const diskGib = machineDiskGib(target.machineSize, target.storagePacks, workspace?.gifted_storage_gib ?? 0)
    if (!machine || diskGib >= machine.diskGib || fitsOnDisk(machine.usedDiskGib, diskGib)) return
    throw new AppError('machineDataTooBig', { used: Math.ceil(machine.usedDiskGib ?? 0), size: diskGib })
}

// A smaller size or fewer packs keep running until the renewal: taking back what this period already
// paid for, and nothing more, is billed to nobody. Read off the workspace, where the webhook holds them.
async function backToHeldMachine(workspaceId: number, subscription: Stripe.Subscription, target: FullPlanSelection): Promise<boolean> {
    if (subscription.status !== 'active' || target.interval !== intervalOfItems(subscription.items.data)) return false
    const { quantities: current } = quantitiesFromItems(subscription.items.data)
    if (ADDON_KEYS.some(key => key !== 'storage_pack' && target.quantities[key] > current[key])) return false
    const { increases } = planItemChanges(subscription, target)
    if (increases.length === 0) return false
    const { data: held } = await selectMaybeSingle(createServiceRoleClient(), 'workspaces', ['machine_size', 'storage_packs'] as const, { id: workspaceId })
    if (!held) return false
    return withinHeldMachine({ machineSize: target.machineSize, storagePacks: target.quantities.storage_pack }, held)
}

// What the card is about to be charged for a set of quantities, before anything is applied.
export type PlanChangePreview = {
    // Total the invoice will carry, tax included: prices are tax-exclusive (TAX_BEHAVIOR), so
    // quoting the pre-tax figure would understate what actually leaves the account.
    dueTodayCents: number
    taxCents: number
    // False while automatic tax is off (a trial started without a card before 2026-09-05, before
    // the setup Checkout collects an address): the figure is pre-tax and the dialog must say so
    // instead of "Includes … tax".
    taxIncluded: boolean
    nextRenewalIso: string | null
}

function isProrationLine(line: Stripe.InvoiceLineItem): boolean {
    return !!(line.parent?.subscription_item_details?.proration || line.parent?.invoice_item_details?.proration)
}

function lineTaxCents(line: Stripe.InvoiceLineItem): number {
    return (line.taxes ?? []).reduce((sum, tax) => sum + tax.amount, 0)
}

// Dry-run of a change on the same interval: same items, same proration, no write. Returns null when
// the change costs nothing today (a decrease only), which needs no confirmation.
export async function previewSubscriptionUpdate(requested: Pick<PlanSelection, 'quantities' | 'machineSize'>): Promise<PlanChangePreview | null> {
    const { subscription } = await requireEditablePlanSubscription()
    const target = selectionOfSubscription(subscription, { ...requested, interval: intervalOfItems(subscription.items.data) })
    assertValidSelection(target)
    const { increases, endingTrial } = planItemChanges(subscription, target)
    if (increases.length === 0) return null

    const invoice = await stripe.invoices.createPreview({
        subscription: subscription.id,
        subscription_details: {
            items: increases,
            proration_behavior: endingTrial ? 'none' : 'always_invoice',
            ...(endingTrial ? { trial_end: 'now' as const } : {}),
        },
    })

    // Ending the trial restarts the period now, so the preview is exactly the invoice about to
    // be collected. A mid-cycle increase is a different beast: the preview is the next invoice
    // and carries the coming cycle's recurring lines alongside the prorations, and only the
    // prorations are charged today. Summing them is right whichever way Stripe scopes the
    // preview. Customer-balance credit is ignored because no path here ever mints any:
    // decreases are applied with `proration_behavior: 'none'`.
    if (endingTrial) return trialEndPreview(invoice, subscription)

    const taxIncluded = subscription.automatic_tax?.enabled ?? true
    const prorations = invoice.lines.data.filter(isProrationLine)
    // No proration line means the preview holds nothing chargeable today that we can name with
    // confidence. Quoting the invoice total there would announce the next cycle as if it were
    // due now, so the dialog falls back to its generic wording instead.
    if (prorations.length === 0) return null

    const amountCents = prorations.reduce((sum, line) => sum + line.amount, 0)
    const taxCents = prorations.reduce((sum, line) => sum + lineTaxCents(line), 0)
    return {
        dueTodayCents: amountCents + taxCents,
        taxCents,
        taxIncluded,
        nextRenewalIso: subscriptionPeriodEndIso(subscription),
    }
}

// Ending a trial restarts the period, so the whole invoice is collected on the spot and its total
// is the figure to announce. Shared by both trial-ending paths: the quote and the charge come from
// the same reading of the same preview.
function trialEndPreview(invoice: Stripe.Invoice, subscription: Stripe.Subscription): PlanChangePreview {
    const taxCents = (invoice.total_taxes ?? []).reduce((sum, tax) => sum + tax.amount, 0)
    return {
        dueTodayCents: invoice.amount_due,
        taxCents,
        taxIncluded: subscription.automatic_tax?.enabled ?? true,
        nextRenewalIso: subscriptionPeriodEndIso(subscription),
    }
}

// Pushes a running trial's end back by `days`, read off Stripe rather than the workspace row so a
// webhook still in flight cannot shorten it. Like `endTrialNow`, nothing is written here: the
// `customer.subscription.updated` webhook moves `trial_ends_at`, and realtime carries it to the
// billing dialog. Returns false when there is no trial left to extend.
export async function extendTrial(subscriptionId: string, days: number, idempotencyKey: string): Promise<boolean> {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId)
    if (subscription.status !== 'trialing' || !subscription.trial_end) return false

    await stripe.subscriptions.update(subscription.id, { trial_end: subscription.trial_end + days * 86_400, proration_behavior: 'none' }, { idempotencyKey })
    return true
}

function trialConversionState(subscription: Stripe.Subscription, hasPaymentMethod: boolean): { status: string; hasPaymentMethod: boolean; cancelAtPeriodEnd: boolean } {
    return { status: subscription.status, hasPaymentMethod, cancelAtPeriodEnd: subscription.cancel_at_period_end }
}

// --- Plan changes from the plan dialog: agents and interval together ---

// Every plan item moved onto `selection`: the base, machine and add-on items keep their ids and change
// price, add-ons and the machine appear or go, and a legacy seat, agent pack or credit pack item goes
// with the old interval, since a subscription bills every item on the same one.
function replacementItems(subscription: Stripe.Subscription, { quantities, interval, machineSize }: FullPlanSelection): PlanItemChange[] {
    const changes: PlanItemChange[] = []
    const kept = new Set<string>()
    const machine = machineOfItems(subscription.items.data)
    for (const item of subscription.items.data) {
        const priceId = item.price?.id
        if (isBasePriceId(priceId)) {
            changes.push({ id: item.id, price: basePriceId(interval), quantity: 1 })
            continue
        }
        if (machineSizeForPriceId(priceId)) {
            if (item.id === machine.item?.id && machineSize !== INCLUDED_MACHINE_SIZE) changes.push({ id: item.id, price: machinePriceId(machineSize, interval), quantity: 1 })
            else changes.push({ id: item.id, deleted: true })
            continue
        }
        const addon = addonForPriceId(priceId)
        if (addon && quantities[addon] > 0 && !kept.has(addon)) {
            kept.add(addon)
            changes.push({ id: item.id, price: priceIdForAddon(addon, interval), quantity: quantities[addon] })
            continue
        }
        if (addon || isLegacyPlanItemPriceId(priceId)) changes.push({ id: item.id, deleted: true })
    }
    if (!machine.item && machineSize !== INCLUDED_MACHINE_SIZE) changes.push({ price: machinePriceId(machineSize, interval), quantity: 1 })
    for (const key of ADDON_KEYS) {
        if (quantities[key] > 0 && !kept.has(key)) changes.push({ price: priceIdForAddon(key, interval), quantity: quantities[key] })
    }
    return changes
}

// How a selection lands on the subscription:
// - during a trial, it ends the trial and bills the whole new plan today;
// - on the same interval, more is billed today (prorated) and less waits for the renewal;
// - monthly to yearly starts the year today, the unused month credited;
// - yearly to monthly waits for the end of the paid year, more agents still billed today.
export type PlanChangeKind = 'end_trial' | 'same_interval' | 'switch_now' | 'switch_at_renewal'

export function planChangeKind(status: string, current: BillingInterval, target: BillingInterval): PlanChangeKind {
    if (status === 'trialing') return 'end_trial'
    if (current === target) return 'same_interval'
    return target === 'yearly' ? 'switch_now' : 'switch_at_renewal'
}

// `paymentClientSecret` is set when the bank asked for 3-D Secure: the change waits as a Stripe
// pending update until the browser completes the payment with it, and lapses untouched otherwise.
export type PlanChangeResult = { trialEnded: boolean; switchAt: string | null; paymentClientSecret: string | null }

// The selection a pending update finishes once the bank confirms it, carried in the update's own
// metadata: Stripe writes it on the subscription at the very moment the paid increase lands, and
// drops it with the update if nobody pays. `finishPendingPlanChange` reads it from the webhook.
const PLAN_CHANGE_AFTER_PAYMENT_KEY = 'plan_change_after_payment'

// Charges the saved card for a change, and holds the change until the charge succeeds. A bank that
// asks for 3-D Secure would make `error_if_incomplete` throw and the customer could never pay; a
// pending update instead hands the browser the invoice's client secret, and Stripe voids the invoice
// and drops the change on its own if nobody confirms it.
export async function updateWithPayment(subscriptionId: string, params: Stripe.SubscriptionUpdateParams, afterPayment: FullPlanSelection | null = null): Promise<string | null> {
    const updated = await stripe.subscriptions.update(subscriptionId, {
        ...params,
        ...(afterPayment ? { metadata: { [PLAN_CHANGE_AFTER_PAYMENT_KEY]: JSON.stringify(afterPayment) } } : {}),
        payment_behavior: 'pending_if_incomplete',
        expand: ['latest_invoice.confirmation_secret'],
    })
    if (!updated.pending_update) return null
    const invoice = typeof updated.latest_invoice === 'object' ? updated.latest_invoice : null
    const clientSecret = invoice?.confirmation_secret?.client_secret
    if (!clientSecret) throw new AppError('chargeRefused')
    await assertPaymentAwaitsConfirmation(clientSecret)
    return clientSecret
}

// A pending update also holds a plain decline, which leaves the browser nothing to confirm: only a
// payment waiting on the bank goes back to it, a refusal comes back in the card's own words.
export async function assertPaymentAwaitsConfirmation(clientSecret: string): Promise<void> {
    const intent = await stripe.paymentIntents.retrieve(clientSecret.split('_secret_')[0]!)
    if (intent.status === 'requires_action') return
    const refusal = intent.last_payment_error
    throw refusal?.type === 'card_error' && refusal.message ? new Error(refusal.message) : new AppError('chargeRefused')
}

// An app slot can only go once no account fills it: the billing dialog greys the button out, and
// this is the same rule for a request that does not come from it. Only a removal is judged, and only
// against the accounts a paid slot holds: the subscriber trial's free slot and an account already
// paused for want of one are not on the bill.
async function assertSlotRemovalLeavesConnections(workspaceId: number, subscription: Stripe.Subscription, target: AddonQuantities): Promise<void> {
    const { quantities: current } = quantitiesFromItems(subscription.items.data)
    const supabase = createServiceRoleClient()
    for (const slug of APP_SLUGS) {
        const addonKey = APP_ADDON_KEYS[slug]
        if (target[addonKey] >= current[addonKey]) continue
        const [{ data: connections }, { data: app }] = await Promise.all([
            selectMany(supabase, 'app_connections', ['status', 'pause_reason'] as const, { workspace_id: workspaceId, app_slug: slug, status: [...SLOT_HOLDING_STATUSES] }),
            selectMaybeSingle(supabase, 'workspace_apps', ['trial_ends_at', 'trial_settled_at'] as const, { workspace_id: workspaceId, app_slug: slug }),
        ])
        const onPaidSlots = (connections ?? []).filter(connection => !(connection.status === 'paused' && (SLOT_PAUSE_REASONS as readonly string[]).includes(connection.pause_reason ?? ''))).length - (subscriberTrialOpen(app) ? 1 : 0)
        const { name, providerLabel } = APP_INFO[slug]
        if (target[addonKey] < onPaidSlots) throw new AppError('disconnectBeforeSlotRemoval', { provider: providerLabel, app: name })
    }
}

export async function changePlan(requested: PlanSelection): Promise<PlanChangeResult> {
    assertValidSelection(fullSelection(requested))
    const { workspaceId, subscription: loaded } = await requireEditablePlanSubscription()
    const selection = selectionOfSubscription(loaded, requested)
    assertValidSelection(selection)
    await assertSlotRemovalLeavesConnections(workspaceId, loaded, selection.quantities)
    await assertMachineFits(workspaceId, { machineSize: selection.machineSize, storagePacks: selection.quantities.storage_pack }, loaded.items.data)
    const subscription = await releasePendingSwitch(loaded)

    if (await backToHeldMachine(workspaceId, subscription, selection)) {
        const { increases, decreases } = planItemChanges(subscription, selection)
        await stripe.subscriptions.update(subscription.id, { items: [...increases, ...decreases], proration_behavior: 'none' })
        return { trialEnded: false, switchAt: null, paymentClientSecret: null }
    }
    const kind = planChangeKind(subscription.status, intervalOfItems(subscription.items.data), selection.interval)

    if (kind === 'end_trial') {
        await assertTrialConvertible(subscription)
        const paymentClientSecret = await updateWithPayment(subscription.id, {
            items: replacementItems(subscription, selection),
            trial_end: 'now',
            proration_behavior: 'none',
        })
        return { trialEnded: true, switchAt: null, paymentClientSecret }
    }

    if (kind === 'switch_now') {
        await assertPaymentMethod(subscription)
        const paymentClientSecret = await updateWithPayment(subscription.id, {
            items: replacementItems(subscription, selection),
            proration_behavior: 'always_invoice',
        })
        return { trialEnded: false, switchAt: null, paymentClientSecret }
    }

    // The increases are billed first and alone: the rest of the change (the decreases, the schedule
    // of a switch at renewal) only follows once they are paid. A later update carrying `items` would
    // make Stripe drop a pending increase and void its invoice, so while the bank is asked the rest
    // waits in the pending update's metadata for `finishPendingPlanChange`.
    const { increases, decreases } = planItemChanges(subscription, selection)
    const finishesLater = decreases.length > 0 || kind === 'switch_at_renewal'
    let paymentClientSecret: string | null = null
    if (increases.length > 0) {
        await assertPaymentMethod(subscription)
        paymentClientSecret = await updateWithPayment(subscription.id, { items: increases, proration_behavior: 'always_invoice' }, finishesLater ? selection : null)
    }
    if (paymentClientSecret) return { trialEnded: false, switchAt: kind === 'same_interval' ? null : subscriptionPeriodEndIso(subscription), paymentClientSecret }

    const switchAt = await finishPlanChange(subscription, selection, { clearAfterPayment: finishesLater && increases.length > 0 })
    return { trialEnded: false, switchAt, paymentClientSecret: null }
}

// The rest of a change once its increase is paid: the decreases, billed to nobody, then the schedule
// of a yearly plan going monthly at its renewal. Runs at once when the card paid on the spot, from
// the webhook once the bank confirmed otherwise, and recomputes everything from the subscription it
// is given so a replay finds nothing left to do.
async function finishPlanChange(subscription: Stripe.Subscription, selection: FullPlanSelection, { clearAfterPayment }: { clearAfterPayment: boolean }): Promise<string | null> {
    const { decreases } = planItemChanges(subscription, selection)
    if (decreases.length > 0 || clearAfterPayment) {
        await stripe.subscriptions.update(subscription.id, {
            ...(decreases.length > 0 ? { items: decreases } : {}),
            proration_behavior: 'none',
            ...(clearAfterPayment ? { metadata: { [PLAN_CHANGE_AFTER_PAYMENT_KEY]: '' } } : {}),
        })
    }

    if (planChangeKind(subscription.status, intervalOfItems(subscription.items.data), selection.interval) !== 'switch_at_renewal') return null
    if (subscription.schedule) return subscriptionPeriodEndIso(subscription)
    const refreshed = await stripe.subscriptions.retrieve(subscription.id)
    return scheduleIntervalSwitch(refreshed, selection)
}

// `customer.subscription.pending_update_applied`: the increase the bank held is paid and on the
// subscription, so is the selection it was part of. The subscription is read again rather than
// taken from the event, whose snapshot would hide a schedule or a clearing a first delivery did.
export async function finishPendingPlanChange(subscription: Stripe.Subscription): Promise<void> {
    if (isTemplateSubscription(subscription) || isLifetimeAddonsSubscription(subscription)) return
    const live = await stripe.subscriptions.retrieve(subscription.id)
    const selection = parsePlanSelection(live.metadata?.[PLAN_CHANGE_AFTER_PAYMENT_KEY])
    if (!selection) return
    await finishPlanChange(live, selection, { clearAfterPayment: false })
    await stripe.subscriptions.update(live.id, { metadata: { [PLAN_CHANGE_AFTER_PAYMENT_KEY]: '' } })
}

async function assertPaymentMethod(subscription: Stripe.Subscription): Promise<void> {
    if (!(await subscriptionHasPaymentMethod(subscription))) throw new AppError('addPaymentMethodFirst')
}

async function assertTrialConvertible(subscription: Stripe.Subscription): Promise<void> {
    const state = trialConversionState(subscription, await subscriptionHasPaymentMethod(subscription))
    if (canEndTrialNow(state)) return
    if (state.status !== 'trialing') throw new AppError('subscriptionAlreadyActive')
    if (state.cancelAtPeriodEnd) throw new AppError('resumeBeforeConverting')
    throw new AppError('addPaymentMethodFirst')
}

// A phase discount is written with exactly one reference: Stripe refuses a coupon and a promotion
// code side by side, and the discount already on the subscription is the one to reuse.
function scheduleDiscountParam(discount: Stripe.SubscriptionSchedule.Phase.Discount): Stripe.SubscriptionScheduleUpdateParams.Phase.Discount | null {
    // Stripe types the expanded `discount` as the phase discount itself, so the id is read untyped.
    const idOf = (ref: unknown): string | null => (typeof ref === 'string' ? ref : ref && typeof ref === 'object' && 'id' in ref && typeof ref.id === 'string' ? ref.id : null)
    const existing = idOf(discount.discount)
    if (existing) return { discount: existing }
    const promotionCode = idOf(discount.promotion_code)
    if (promotionCode) return { promotion_code: promotionCode }
    const coupon = idOf(discount.coupon)
    return coupon ? { coupon } : null
}

// A yearly plan moving to monthly keeps the year it paid for: a two-phase schedule runs the current
// items to the end of the period, then the monthly ones, and releases the subscription after one
// monthly cycle so it is a plain subscription again. Phase one is copied whole, discounts included,
// because a phase written without them drops them.
async function scheduleIntervalSwitch(subscription: Stripe.Subscription, selection: FullPlanSelection): Promise<string> {
    const schedule = await stripe.subscriptionSchedules.create({ from_subscription: subscription.id })
    const current = schedule.phases[0]
    if (!current) throw new AppError('readCurrentBillingPeriodFailed')

    await stripe.subscriptionSchedules.update(schedule.id, {
        end_behavior: 'release',
        phases: [
            {
                items: current.items.map(item => ({ price: typeof item.price === 'string' ? item.price : item.price.id, quantity: item.quantity })),
                discounts: (current.discounts ?? []).flatMap(discount => scheduleDiscountParam(discount) ?? []),
                start_date: current.start_date,
                end_date: current.end_date,
            },
            { items: planLineItems(selection), duration: { interval: 'month', interval_count: 1 }, proration_behavior: 'none' },
        ],
    })
    return new Date(current.end_date * 1000).toISOString()
}

// Any other change to the plan, a cancellation included, supersedes a switch waiting for the
// renewal: the schedule is released first, so the subscription takes direct updates again.
export async function releasePendingSwitch(subscription: Stripe.Subscription): Promise<Stripe.Subscription> {
    if (!subscription.schedule) return subscription
    const scheduleId = typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule.id
    await stripe.subscriptionSchedules.release(scheduleId)
    return stripe.subscriptions.retrieve(subscription.id)
}

export async function cancelPendingSwitch(): Promise<void> {
    const { subscription } = await requireEditablePlanSubscription()
    await releasePendingSwitch(subscription)
}

// What the plan dialog quotes for a selection, read off the same items the change would send.
// null when nothing is charged today: a decrease, or a switch to monthly, both landing at renewal.
export type PlanQuote = PlanChangePreview & {
    kind: PlanChangeKind
    // The part of the current period given back on a switch to yearly, as a positive amount.
    unusedCreditCents: number
}

export async function previewPlanChange(requested: PlanSelection): Promise<PlanQuote | null> {
    assertValidSelection(fullSelection(requested))
    const { workspaceId, subscription } = await requireEditablePlanSubscription()
    const selection = selectionOfSubscription(subscription, requested)
    assertValidSelection(selection)
    await assertMachineFits(workspaceId, { machineSize: selection.machineSize, storagePacks: selection.quantities.storage_pack }, subscription.items.data)
    if (await backToHeldMachine(workspaceId, subscription, selection)) return null
    const kind = planChangeKind(subscription.status, intervalOfItems(subscription.items.data), selection.interval)

    if (kind === 'end_trial' || kind === 'switch_now') {
        const invoice = await stripe.invoices.createPreview({
            subscription: subscription.id,
            subscription_details: {
                items: replacementItems(subscription, selection),
                proration_behavior: kind === 'end_trial' ? 'none' : 'always_invoice',
                ...(kind === 'end_trial' ? { trial_end: 'now' as const } : {}),
            },
        })
        const unusedCreditCents = -invoice.lines.data.filter(line => isProrationLine(line) && line.amount < 0).reduce((sum, line) => sum + line.amount, 0)
        return { ...trialEndPreview(invoice, subscription), kind, unusedCreditCents }
    }

    const preview = await previewSubscriptionUpdate(selection)
    return preview ? { ...preview, kind, unusedCreditCents: 0 } : null
}
