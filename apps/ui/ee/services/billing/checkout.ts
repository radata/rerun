import { refuseManagedWorkspace } from '@/app/api/_auth/managed-workspace'
import { requireWorkspaceId } from '@/app/api/_auth/ownership'
import { getAppOrigin } from '@/lib/app-origin'
import { BASE_PLAN_SLUG, INCLUDED_MACHINE_SIZE, PLAN_CURRENCY, ZERO_QUANTITIES, isLifetimePlan } from '@/ee/lib/billing/plans'
import { affiliateReferralMetadata } from '@/ee/lib/billing/affiliate'
import { isSubscriptionEntitled } from '@/ee/lib/billing/entitlement'
import { isTemplateSubscription } from '@/ee/lib/billing/marketplace'
import { isLifetimeAddonsSubscription } from '@/ee/lib/billing/lifetime-addons'
import { trialArm } from '@/ee/lib/billing/trial-experiment'
import { basePriceId, stripe } from '@/ee/lib/billing/stripe'
import { TRIAL_DAYS, type ForemanClient } from '@rerun/contracts'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { getServerSession } from '@/supabase/session/getServerSession'
import { isPhoneStepPending } from '@/app/api/_services/phone-gate.service'
import { AppError } from '@/lib/i18n/action-error'
import { selectMaybeSingle, selectSingle } from '@/supabase/supabase-helpers'
import { resolveEngineWaitlist } from '@/app/api/_services/waitlist.service'
import type Stripe from 'stripe'
import { ensureCustomerEmail, ensureStripeCustomer } from './customer'
import { assertValidSelection, type FullPlanSelection, fullSelection, planLineItems, type PlanSelection } from './selection'
import { requireEditablePlanSubscription } from './subscription'
import { adoptCheckoutPaymentMethodAsDefault, applySubscriptionToWorkspace, checkoutPaymentMethodId } from './webhooks'

// Discriminates our setup-mode Checkout sessions in the `checkout.session.completed` webhook, which
// otherwise only knows subscription-mode sessions: the card a trial started without is collected
// there.
export const PLAN_CARD_SETUP_KIND = 'plan_card_setup'

export const PLAN_PAYMENT_METHOD_TYPES: Stripe.Checkout.SessionCreateParams.PaymentMethodType[] = ['card', 'link']

// The waitlist wall only lives in the browser, and a template or share sheet opened over it used to
// start a trial on a workspace with no machine to give it. Every way onto the plan checks here.
export const ENGINE_WAITLIST_MESSAGE = 'Every machine is taken right now. Your trial can start as soon as one frees up.'

// Everything the plan Checkout session carries but its line items, which are the caller's: the free
// trial when the workspace has never had one, billed today otherwise, and the card collected either
// way. The limits are only applied to the workspace once the session completes, via the webhook.
async function basePlanCheckoutParams(): Promise<Omit<Stripe.Checkout.SessionCreateParams, 'line_items'>> {
    // Before the customer: a refused account leaves no orphan behind in Stripe.
    const { session } = await getServerSession()
    if (session && (await isPhoneStepPending(createServiceRoleClient(), session.id))) throw new AppError('phoneRequired')
    // The webhook writes the base plan over the workspace, so cancelling Pro later would take the
    // lifetime access away with it.
    const { data: current } = await selectSingle(createServiceRoleClient(), 'workspaces', ['plan'] as const, { id: await requireWorkspaceId() })
    if (isLifetimePlan(current)) throw new AppError('lifetimePlan')

    const { workspaceId, customerId } = await ensureStripeCustomer()
    if (await resolveEngineWaitlist(workspaceId)) throw new AppError('engineWaitlist')

    await refuseSecondPlanSubscription(workspaceId, customerId)
    await ensureCustomerEmail(customerId)

    // One trial per workspace, marked by `trial_ends_at`: the column is never cleared by the Stripe
    // sync (applySubscriptionToWorkspace), so non-null means the trial is spent, whatever came after.
    //
    // A workspace already entitled without Stripe behind it (a retired invitation code) is
    // the other way in here, and it must be billed from day one: a redeemed code left `trial_ends_at`
    // null, so without this check it would be handed a trial on top of the plan it already has.
    const supabase = createServiceRoleClient()
    const { data: workspace } = await selectSingle(supabase, 'workspaces', ['trial_ends_at', 'subscription_status'] as const, { id: workspaceId })
    const trialEligible = !workspace?.trial_ends_at && !isSubscriptionEntitled(workspace?.subscription_status)

    const referral = await affiliateReferralMetadata()
    const params: Omit<Stripe.Checkout.SessionCreateParams, 'line_items'> = {
        mode: 'subscription',
        customer: customerId,
        // On the session because that is where Affonso looks, and on the subscription because that
        // is what bills every month after this one. The workspace id rides along so a session can be
        // read back and matched to its buyer without trusting the caller.
        metadata: { ...referral, workspace_id: String(workspaceId) },
        // Passed explicitly, and it has to be: left out, Stripe picks the currency from the
        // buyer's IP, and the live prices still carry the euro `currency_options` from when Rerun
        // sold in two currencies, so a European buyer would be charged in euros.
        currency: PLAN_CURRENCY,
        subscription_data: {
            metadata: { workspace_id: String(workspaceId), plan: BASE_PLAN_SLUG, ...referral },
            ...(trialEligible ? { trial_period_days: TRIAL_DAYS } : {}),
        },
        // Stripe's default in subscription mode, spelled out because it is the whole point: a trial
        // only starts once a card is on file, so there is nothing to cancel for lack of one.
        payment_method_collection: 'always',
        // Listed rather than left to the Dashboard: a method Stripe adds there (Amazon Pay) shows up in
        // the form untested, and Amazon Pay fails every trial setup. Apple and Google Pay ride on `card`.
        payment_method_types: PLAN_PAYMENT_METHOD_TYPES,
        // Plan prices are tax-exclusive: the advertised figure is the pre-tax base and Stripe adds
        // the buyer's local tax on top. Paired with `tax_id_collection`, a business buyer with a
        // valid intra-community VAT number reverse-charges it back to zero.
        automatic_tax: { enabled: true },
        tax_id_collection: { enabled: true },
        // Required as soon as an existing customer is passed, otherwise Stripe refuses to calculate.
        customer_update: { address: 'auto', name: 'auto' },
        allow_promotion_codes: true,
    }
    return params
}

// The trial the cardless arm of the trial test starts, without a card and without leaving the app:
// the subscription is created server-side and applied to the workspace on the spot, so the foreman
// can build on the turn that follows the user confirming it. Stripe stays the source of truth: the
// `customer.subscription.created` webhook repeats the same idempotent sync, and without a card by the
// end of the trial Stripe cancels the subscription (`missing_payment_method`), which the deletion
// handler turns into agents switched off and the workspace paused.
//
// Returns whether the workspace is entitled once this is done. Anything that disqualifies it (an
// anonymous session, a trial already spent, the card arm) answers false rather than
// throwing: the caller falls back on the card checkout, which knows how to bill a spent trial.
// The app sells nothing and has no card checkout to fall back on, so a trial it starts skips the arm.
export async function startCardlessTrial(client: ForemanClient = 'web'): Promise<boolean> {
    const { session } = await getServerSession()
    if (!session || session.is_anonymous) return false

    const workspaceId = await requireWorkspaceId()
    const supabase = createServiceRoleClient()
    const { data: workspace } = await selectSingle(supabase, 'workspaces', ['trial_ends_at', 'subscription_status', 'organization_id'] as const, { id: workspaceId })
    if (!workspace) return false
    refuseManagedWorkspace(workspace)
    if (isSubscriptionEntitled(workspace.subscription_status)) return true
    if (workspace.trial_ends_at) return false
    if (client === 'web' && trialArm(workspaceId) === 'card') return false
    if (await isPhoneStepPending(supabase, session.id)) throw new AppError('phoneRequired')
    if (await resolveEngineWaitlist(workspaceId)) throw new AppError('engineWaitlist')

    const { customerId } = await ensureStripeCustomer()
    await refuseSecondPlanSubscription(workspaceId, customerId)

    const referral = await affiliateReferralMetadata()
    const subscription = await stripe.subscriptions.create(
        {
            customer: customerId,
            items: [{ price: basePriceId('monthly'), quantity: 1 }],
            // Same trap as the checkout: left out, Stripe mints the subscription in whatever
            // `currency_options` the live price still carries.
            currency: PLAN_CURRENCY,
            trial_period_days: TRIAL_DAYS,
            trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
            metadata: { workspace_id: String(workspaceId), plan: BASE_PLAN_SLUG, origin: client, ...referral },
            // No address yet, so there is nothing to calculate: tax is switched back on when the card
            // is collected (applyCardSetupSession).
            automatic_tax: { enabled: false },
            payment_settings: { save_default_payment_method: 'on_subscription' },
        },
        // A second tab or a retried request resolves to the same subscription instead of two.
        { idempotencyKey: `cardless-trial-ws-${workspaceId}` }
    )

    await applySubscriptionToWorkspace(subscription)
    return isSubscriptionEntitled(subscription.status)
}

// The card trial sells one plan, with nothing to pick: the base plan, billed monthly once it ends.
const CARD_TRIAL_SELECTION: FullPlanSelection = { quantities: ZERO_QUANTITIES, interval: 'monthly', machineSize: INCLUDED_MACHINE_SIZE }

// Marks the session of a card trial, whose line items the dialog may not change.
const CARD_TRIAL_METADATA_KEY = 'card_trial'
const TERMS_ACCEPTED_METADATA_KEY = 'terms_accepted_at'

export type PlanCheckoutSession = { clientSecret: string; sessionId: string; trial: boolean }

// The plan Checkout, rendered by the app itself (`ui_mode: 'elements'`): the Payment Element sits in
// the dialog's own column, under the dialog's own summary and button. Stripe still creates the
// subscription, computes the tax and takes promotion codes, exactly as on the hosted page.
//
// Two differences with the hosted session. The terms acceptance and its immediate-performance notice
// are shown by the dialog, because this mode refuses `custom_text`, and recorded on the session by
// acceptPlanTerms as the box is ticked. And the line items can change while the session is open
// (updatePlanCheckoutSession), so the agents slider and the interval toggle need no new session.
export async function createPlanCheckoutSession(requested: PlanSelection): Promise<PlanCheckoutSession> {
    const selection = fullSelection(requested)
    assertValidSelection(selection)
    const params = await basePlanCheckoutParams()
    const trial = !!params.subscription_data?.trial_period_days

    const checkout = await stripe.checkout.sessions.create({
        ...params,
        line_items: planLineItems(trial ? CARD_TRIAL_SELECTION : selection),
        metadata: { ...params.metadata, ...(trial ? { [CARD_TRIAL_METADATA_KEY]: '1' } : {}) },
        // The address is what the tax is computed from, so the dialog always renders the address form.
        billing_address_collection: 'required',
        ui_mode: 'elements',
        // Only reached by a payment method that leaves the page to authenticate; a card confirms in place.
        return_url: `${await getAppOrigin()}/?billing=success`,
    })

    if (!checkout.client_secret) throw new Error('Stripe did not return a checkout secret')
    return { clientSecret: checkout.client_secret, sessionId: checkout.id, trial }
}

async function requireOpenPlanSession(sessionId: string): Promise<Stripe.Checkout.Session> {
    const workspaceId = await requireWorkspaceId()
    const session = await stripe.checkout.sessions.retrieve(sessionId)
    if (session.metadata?.workspace_id !== String(workspaceId)) throw new AppError('checkoutOtherWorkspace')
    if (session.status !== 'open') throw new AppError('checkoutClosed')
    return session
}

// The line items are sent whole, every time: Stripe drops whatever the list leaves out, which is how
// an interval switch replaces every price at once. The browser then reloads the session through
// `runServerUpdate`, so the totals it shows are Stripe's own.
export async function updatePlanCheckoutSession(sessionId: string, requested: PlanSelection): Promise<void> {
    const selection = fullSelection(requested)
    assertValidSelection(selection)
    const session = await requireOpenPlanSession(sessionId)
    if (session.mode !== 'subscription') throw new AppError('checkoutNotPlan')
    if (session.metadata?.[CARD_TRIAL_METADATA_KEY]) throw new AppError('trialPlanLocked')

    await stripe.checkout.sessions.update(sessionId, { line_items: planLineItems(selection) })
}

// The buyer ticked the terms in the dialog: the timestamp lands on the session, where Stripe keeps
// the rest of the evidence a dispute turns on.
export async function acceptPlanTerms(sessionId: string): Promise<void> {
    await requireOpenPlanSession(sessionId)
    await stripe.checkout.sessions.update(sessionId, { metadata: { [TERMS_ACCEPTED_METADATA_KEY]: new Date().toISOString() } })
}

// What became of a session, for the surface that opened it. The webhook is the only writer of the
// entitlement, so this is a read: `pending` means it has not landed yet, and `trial_refused` is the
// one outcome where a completed checkout leaves the workspace with nothing (enforceTrialCardClaim
// cancels a trial started on a card that already had one).
export type CheckoutOutcome = { state: 'entitled' | 'trial_refused' | 'pending' }

export async function readCheckoutOutcome(sessionId: string): Promise<CheckoutOutcome> {
    const workspaceId = await requireWorkspaceId()
    const session = await stripe.checkout.sessions.retrieve(sessionId)
    if (session.metadata?.workspace_id !== String(workspaceId)) throw new AppError('checkoutOtherWorkspace')

    const supabase = createServiceRoleClient()
    const { data: workspace } = await selectSingle(supabase, 'workspaces', ['subscription_status', 'trial_ends_at'] as const, { id: workspaceId })
    if (isSubscriptionEntitled(workspace?.subscription_status)) return { state: 'entitled' }

    // A trial that was refused for card reuse is cancelled the moment it is created, and the
    // workspace is stamped as having spent its trial. Session complete plus trial spent plus no
    // entitlement is that case, and waiting longer would not change it.
    if (session.status === 'complete' && workspace?.trial_ends_at) return { state: 'trial_refused' }
    return { state: 'pending' }
}

// A subscription in any of these is still being billed, so a second one is a second bill.
const LIVE_SUBSCRIPTION_STATUSES = new Set<Stripe.Subscription.Status>(['active', 'trialing', 'past_due', 'unpaid'])

// Checkout mints a brand new subscription every time it completes, so a workspace that already has
// one and reaches this again pays twice for the same month. It is reachable: a failed renewal
// leaves the workspace past_due, and the way out of past_due is the portal, never a second
// subscription.
//
// Two passes, because either source can be the stale one: the workspace column is what the rest of
// the billing code trusts, and the customer's own subscriptions catch a column that was never
// written (a webhook that 500'd, a subscription created out of band).
//
// `besides` are subscriptions the caller is about to adopt or to end, already live on the customer.
export async function refuseSecondPlanSubscription(workspaceId: number, customerId: string, { besides = [] }: { besides?: string[] } = {}): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: workspace } = await selectMaybeSingle(supabase, 'workspaces', ['stripe_subscription_id'] as const, { id: workspaceId })

    if (workspace?.stripe_subscription_id && !besides.includes(workspace.stripe_subscription_id)) {
        const current = await stripe.subscriptions.retrieve(workspace.stripe_subscription_id).catch(() => null)
        if (current && LIVE_SUBSCRIPTION_STATUSES.has(current.status)) throw new AppError('alreadySubscribed')
    }

    const { data: subscriptions } = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 })
    if (subscriptions.some(subscription => !besides.includes(subscription.id) && !isTemplateSubscription(subscription) && !isLifetimeAddonsSubscription(subscription) && LIVE_SUBSCRIPTION_STATUSES.has(subscription.status))) {
        throw new AppError('alreadySubscribed')
    }
}

// The card form of the plan dialogs: a card for a trial that started without one (the dialog then
// runs the plan change itself), a new card for a paid plan, and the card that settles a failed
// payment. Same setup session as above, rendered by the app's own UI.
export async function createPlanCardSetupSession(): Promise<{ clientSecret: string; sessionId: string }> {
    const { workspaceId, subscription } = await requireEditablePlanSubscription({ allowPastDue: true })

    const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id
    await ensureCustomerEmail(customerId)
    const checkout = await stripe.checkout.sessions.create({
        mode: 'setup',
        customer: customerId,
        currency: PLAN_CURRENCY,
        payment_method_types: PLAN_PAYMENT_METHOD_TYPES,
        billing_address_collection: 'required',
        customer_update: { address: 'auto', name: 'auto' },
        tax_id_collection: { enabled: true },
        metadata: {
            kind: PLAN_CARD_SETUP_KIND,
            workspace_id: String(workspaceId),
            subscription_id: subscription.id,
        },
        ui_mode: 'elements',
        return_url: `${await getAppOrigin()}/?billing=1`,
    })

    if (!checkout.client_secret) throw new Error('Stripe did not return a checkout secret')
    return { clientSecret: checkout.client_secret, sessionId: checkout.id }
}

// The browser's half of a completed setup session, run with the buyer's own session: the card is
// handed to the subscription. A trial paying now goes on from the dialog, which runs the plan change
// itself once the card is saved; a tab closed before that leaves a card on file, which converts the
// trial on its last day all the same.
//
// A failed payment is settled here: the new card pays the invoice still open, and a decline on it
// comes back to the person who typed the card. Only here and never in the webhook, for that reason.
export async function completeCardSetupSession(session: Stripe.Checkout.Session): Promise<void> {
    await applyCardSetupSession(session)

    const { subscription } = await requireEditablePlanSubscription({ allowPastDue: true })
    if (subscription.status === 'past_due') await payOpenInvoice(subscription, await checkoutPaymentMethodId(session, subscription))
}

async function payOpenInvoice(subscription: Stripe.Subscription, paymentMethodId: string | null): Promise<void> {
    const { data: open } = await stripe.invoices.list({ subscription: subscription.id, status: 'open', limit: 1 })
    const invoice = open[0]
    if (!invoice?.id) return
    await stripe.invoices.pay(invoice.id, paymentMethodId ? { payment_method: paymentMethodId } : {})
}

// Hand the card collected by a setup session to the plan subscription, then switch automatic tax
// back on now that the address exists. Runs from both the browser (completeCardSetupSession) and
// the webhook, so every step is idempotent: writing the same default twice is a no-op.
export async function applyCardSetupSession(session: Stripe.Checkout.Session): Promise<void> {
    const subscriptionId = session.metadata?.subscription_id
    if (!subscriptionId) return

    const subscription = await stripe.subscriptions.retrieve(subscriptionId)
    // The trial can have lapsed between the session being opened and the card arriving; a
    // canceled subscription refuses updates, and there is nothing left to convert anyway.
    if (subscription.status === 'canceled') return

    const paymentMethodId = await checkoutPaymentMethodId(session, subscription)
    if (paymentMethodId) await stripe.subscriptions.update(subscription.id, { default_payment_method: paymentMethodId })
    await adoptCheckoutPaymentMethodAsDefault(session, subscription)
    await enableAutomaticTaxOnPlanSubscription(subscription.id)
}

// Best effort: if the address still fails Stripe's tax location check, the card is saved all the
// same and the subscription simply keeps billing tax-free rather than failing the whole flow.
async function enableAutomaticTaxOnPlanSubscription(subscriptionId: string): Promise<void> {
    try {
        await stripe.subscriptions.update(subscriptionId, { automatic_tax: { enabled: true } })
    } catch (err) {
        console.error('[billing] could not enable automatic tax after card setup', err)
    }
}
