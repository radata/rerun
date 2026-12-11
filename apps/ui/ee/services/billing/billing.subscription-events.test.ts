// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { m, WORKSPACE_ID, useDb, sub, resetBillingMocks } from './billing.harness'
import type Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { subscriptionOfInvoice } from '@/ee/lib/billing/stripe'
import { markSubscriptionCanceled, markSubscriptionPastDue, stampFirstPlanPayment } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('markSubscriptionCanceled', () => {
    it('ignores a template subscription', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1' } })
        await markSubscriptionCanceled(sub({ metadata: { kind: 'template_purchase' } }))
        expect(db.calls).toEqual([])
    })

    // A lifetime workspace has no plan subscription, which ownsWorkspacePlan reads as "anything is
    // mine": giving back its slots must not cancel the plan that keeps its machine running.
    it('ignores the subscription of a lifetime workspace slots', async () => {
        const db = useDb({ row: { stripe_subscription_id: null } })
        await markSubscriptionCanceled(sub({ metadata: { kind: 'lifetime_addons', workspace_id: String(WORKSPACE_ID) } }))
        expect(db.calls).toEqual([])
    })

    it('leaves the workspace alone when it is billed on another subscription', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_other' } })
        await markSubscriptionCanceled(sub())
        expect(db.updates()).toEqual([])
        expect(m.reconcileAgentActivation).not.toHaveBeenCalled()
    })

    it('cancels the workspace, switches its agents off and reports it', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1' } })
        m.reconcileAgentActivation.mockResolvedValue(['a1'])
        const subscription = sub({ status: 'canceled' })
        await markSubscriptionCanceled(subscription)
        expect(db.updates()).toEqual([{ subscription_status: 'canceled' }])
        expect(m.requestAgentActivationSync).toHaveBeenCalledWith(['a1'])
        expect(m.reportSubscriptionCancelled).toHaveBeenCalledWith(subscription, WORKSPACE_ID)
    })

    it('fails when the workspace write fails', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1' }, updateError: { message: 'db down' } })
        await expect(markSubscriptionCanceled(sub())).rejects.toMatchObject({ message: 'db down' })
        expect(m.reportSubscriptionCancelled).not.toHaveBeenCalled()
    })
    // Read as "not this workspace's subscription", the cancellation would be acknowledged and lost.
    it('fails when the workspace cannot be read, so Stripe retries', async () => {
        const db = useDb({ readError: { message: 'db down' } })
        await expect(markSubscriptionCanceled(sub())).rejects.toThrow('could not read the plan of workspace 7: db down')
        expect(db.updates()).toEqual([])
        expect(m.reconcileAgentActivation).not.toHaveBeenCalled()
    })

    it('fails when the workspace of a customer cannot be looked up', async () => {
        useDb({ readError: { message: 'db down' } })
        await expect(markSubscriptionCanceled(sub({ metadata: { plan: 'base' } }))).rejects.toThrow('could not find the workspace of sub_1: db down')
    })
})

describe('markSubscriptionPastDue', () => {
    const invoice = { id: 'in_1', attempt_count: 1, amount_due: 4900, currency: 'usd', hosted_invoice_url: 'https://pay.stripe.test/in_1' } as Stripe.Invoice

    it('ignores the subscription of a lifetime workspace slots', async () => {
        const db = useDb({ row: { stripe_subscription_id: null, subscription_status: 'active', first_paid_at: null } })
        await markSubscriptionPastDue(sub({ metadata: { kind: 'lifetime_addons' } }), invoice)
        expect(db.calls).toEqual([])
        expect(m.sendPaymentFailedNotice).not.toHaveBeenCalled()
    })
    const PAID_AT = '2026-08-01T00:00:00.000Z'

    it('tells a paying workspace its renewal was declined, on the first attempt', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active', first_paid_at: PAID_AT } })
        await markSubscriptionPastDue(sub(), invoice)
        expect(m.sendPaymentFailedNotice).toHaveBeenCalledWith(db.client, WORKSPACE_ID, { id: 'in_1', amountDueCents: 4900, currency: 'usd', hostedUrl: 'https://pay.stripe.test/in_1', firstCharge: false })
    })

    it('starts the grace on the first attempt, and leaves it alone on a retry', async () => {
        const first = useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active', first_paid_at: PAID_AT, payment_failed_at: null } })
        await markSubscriptionPastDue(sub(), invoice)
        expect(first.updates()).toEqual([{ subscription_status: 'past_due', payment_failed_at: expect.any(String) }])

        const retry = useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'past_due', first_paid_at: PAID_AT, payment_failed_at: '2026-11-28T00:00:00.000Z' } })
        await markSubscriptionPastDue(sub(), { ...invoice, attempt_count: 2 } as Stripe.Invoice)
        expect(retry.updates()).toEqual([{ subscription_status: 'past_due' }])
    })

    it('starts the grace and tells the owner on a retry that is the first decline it hears of', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active', first_paid_at: PAID_AT, payment_failed_at: '2026-09-01T00:00:00.000Z' } })
        await markSubscriptionPastDue(sub(), { ...invoice, attempt_count: 2 } as Stripe.Invoice)
        expect(db.updates()).toEqual([{ subscription_status: 'past_due', payment_failed_at: expect.any(String) }])
        expect(m.sendPaymentFailedNotice).toHaveBeenCalledWith(db.client, WORKSPACE_ID, expect.objectContaining({ id: 'in_1', firstCharge: false }))
    })

    it('dates a past_due retry that finds no date, without telling the owner again', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'past_due', first_paid_at: PAID_AT, payment_failed_at: null } })
        await markSubscriptionPastDue(sub(), { ...invoice, attempt_count: 3 } as Stripe.Invoice)
        expect(db.updates()).toEqual([{ subscription_status: 'past_due', payment_failed_at: expect.any(String) }])
        expect(m.sendPaymentFailedNotice).not.toHaveBeenCalled()
    })

    it('leaves a trial alone while its bank asks for 3-D Secure on the pending change', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing', first_paid_at: null } })
        await markSubscriptionPastDue(sub({ status: 'trialing', pending_update: { expires_at: 1 }, latest_invoice: 'in_1' }), invoice)
        expect(db.updates()).toEqual([])
        expect(m.sendPaymentFailedNotice).not.toHaveBeenCalled()
        expect(m.reportTrialPaymentFailed).not.toHaveBeenCalled()
    })

    it('fails when the workspace cannot be read, without telling anyone', async () => {
        const db = useDb({ readError: { message: 'db down' } })
        await expect(markSubscriptionPastDue(sub(), invoice)).rejects.toThrow('db down')
        expect(db.updates()).toEqual([])
        expect(m.sendPaymentFailedNotice).not.toHaveBeenCalled()
    })

    it('stays silent when Stripe retries the same invoice', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'past_due', first_paid_at: PAID_AT, payment_failed_at: '2026-11-28T00:00:00.000Z' } })
        await markSubscriptionPastDue(sub(), { ...invoice, attempt_count: 2 } as Stripe.Invoice)
        expect(m.sendPaymentFailedNotice).not.toHaveBeenCalled()
    })

    it('tells a trial its first charge was declined, as a first charge', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing', first_paid_at: null } })
        await markSubscriptionPastDue(sub(), invoice)
        expect(m.sendPaymentFailedNotice).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, expect.objectContaining({ firstCharge: true }))
    })

    it('flags the workspace past_due without reporting a trial failure on a paid plan', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        await markSubscriptionPastDue(sub(), invoice)
        expect(db.updates()).toEqual([expect.objectContaining({ subscription_status: 'past_due' })])
        expect(m.reportTrialPaymentFailed).not.toHaveBeenCalled()
    })

    it('reports a failed first charge at the end of a trial', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing' } })
        const subscription = sub()
        await markSubscriptionPastDue(subscription, invoice)
        expect(m.reportTrialPaymentFailed).toHaveBeenCalledWith(subscription, WORKSPACE_ID, invoice)
    })

    it('ignores a sibling subscription the workspace is not billed on', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_other', subscription_status: 'active' } })
        await markSubscriptionPastDue(sub(), invoice)
        expect(db.updates()).toEqual([])
    })

    it('fails when the workspace write fails', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing' }, updateError: { message: 'db down' } })
        await expect(markSubscriptionPastDue(sub(), invoice)).rejects.toMatchObject({ message: 'db down' })
        expect(m.reportTrialPaymentFailed).not.toHaveBeenCalled()
    })
})

describe('stampFirstPlanPayment', () => {
    const paid = { id: 'in_1', amount_paid: 4900 } as Stripe.Invoice

    it('stamps nothing for a zero invoice', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', first_paid_at: null } })
        await stampFirstPlanPayment({ id: 'in_0', amount_paid: 0 } as Stripe.Invoice)
        expect(subscriptionOfInvoice).not.toHaveBeenCalled()
        expect(db.calls).toEqual([])
        expect(m.reportTrialConverted).not.toHaveBeenCalled()
    })

    it('stamps the first real charge on the plan', async () => {
        const subscription = sub()
        vi.mocked(subscriptionOfInvoice).mockResolvedValue(subscription)
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', first_paid_at: null } })
        await stampFirstPlanPayment(paid)
        expect(db.updates()).toEqual([{ first_paid_at: expect.any(String) }])
        expect(m.reportTrialConverted).toHaveBeenCalledWith(subscription, WORKSPACE_ID)
    })

    it('keeps the first stamp once set', async () => {
        vi.mocked(subscriptionOfInvoice).mockResolvedValue(sub())
        const db = useDb({ row: { stripe_subscription_id: 'sub_1', first_paid_at: '2026-09-01T00:00:00Z' } })
        await stampFirstPlanPayment(paid)
        expect(db.updates()).toEqual([])
        expect(m.reportTrialConverted).not.toHaveBeenCalled()
    })

    it('ignores a template invoice and a subscription the workspace is not billed on', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_other', first_paid_at: null } })
        vi.mocked(subscriptionOfInvoice).mockResolvedValueOnce(sub({ metadata: { kind: 'template_purchase', workspace_id: '7' } }))
        await stampFirstPlanPayment(paid)
        vi.mocked(subscriptionOfInvoice).mockResolvedValueOnce(sub())
        await stampFirstPlanPayment(paid)
        vi.mocked(subscriptionOfInvoice).mockResolvedValueOnce(null)
        await stampFirstPlanPayment(paid)
        expect(db.updates()).toEqual([])
        expect(m.reportTrialConverted).not.toHaveBeenCalled()
    })

    it('fails when the workspace write fails', async () => {
        vi.mocked(subscriptionOfInvoice).mockResolvedValue(sub())
        useDb({ row: { stripe_subscription_id: 'sub_1', first_paid_at: null }, updateError: { message: 'db down' } })
        await expect(stampFirstPlanPayment(paid)).rejects.toMatchObject({ message: 'db down' })
        expect(m.reportTrialConverted).not.toHaveBeenCalled()
    })
})
