// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { m, WORKSPACE_ID, useDb, sub, resetBillingMocks } from './billing.harness'
import type Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stripe } from '@/ee/lib/billing/stripe'
import { cancelSubscription, claimRetentionOffer, getCancelFlowState, requestRenewalReminder, resumeSubscription } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('the cancel flow', () => {
    const DAY_S = 86_400
    const nowS = () => Math.floor(Date.now() / 1000)
    const paidRow = { stripe_subscription_id: 'sub_1', subscription_status: 'active' }

    function paying(fields: Record<string, unknown> = {}) {
        const end = nowS() + 27 * DAY_S
        const subscription = sub({ default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1, end }], ...fields }) as unknown as { items: { data: Record<string, unknown>[] } }
        subscription.items.data[0].current_period_start = end - 30 * DAY_S
        subscription.items.data[0].price = { id: 'price_base', currency: 'usd', unit_amount: 2900, product: 'prod_base' }
        return subscription as unknown as Stripe.Subscription
    }

    describe('getCancelFlowState', () => {
        it('quotes the share of the month already paid, the reminder and the $1 offer', async () => {
            useDb({ row: paidRow })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(paying() as never)

            const state = await getCancelFlowState()

            expect(state.phase).toBe('paid')
            expect(state.paidLeftCents).toBe(2610)
            expect(Date.parse(state.endsAt) - Date.parse(state.reminderAt ?? '')).toBe(7 * DAY_S * 1000)
            expect(state.offer).toMatchObject({ kind: 'base_1usd', priceCents: 100, fullPriceCents: 2900, basePriceCents: 2900 })
        })

        it('words the $1 offer against $49 for a workspace still billed $49', async () => {
            useDb({ row: paidRow })
            const subscription = paying() as unknown as { items: { data: { price: { id: string; unit_amount: number } }[] } }
            subscription.items.data[0].price.id = 'price_base_49'
            subscription.items.data[0].price.unit_amount = 4900
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never)

            const state = await getCancelFlowState()

            expect(state.offer).toMatchObject({ kind: 'base_1usd', priceCents: 100, fullPriceCents: 4900, basePriceCents: 4900 })
        })

        it('offers half off the first month to a trial with a card, and no reminder in its last day', async () => {
            useDb({ row: { ...paidRow, subscription_status: 'trialing' } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(paying({ status: 'trialing', trial_end: nowS() + 12 * 3600 }) as never)

            const state = await getCancelFlowState()

            expect(state).toMatchObject({ phase: 'trial', reminderAt: null, paidLeftCents: 0, offer: { kind: 'trial_half', priceCents: 1450 } })
        })

        it('makes no offer to a workspace that already had one', async () => {
            useDb({ row: paidRow })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(paying({ metadata: { workspace_id: String(WORKSPACE_ID), retention_offer_claimed_at: '2026-09-01T00:00:00Z' } }) as never)

            await expect(getCancelFlowState()).resolves.toMatchObject({ offer: null })
        })

        it('refuses a trial without a card, which ends on its own', async () => {
            useDb({ row: { ...paidRow, subscription_status: 'trialing' } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(paying({ status: 'trialing', default_payment_method: null, trial_end: nowS() + DAY_S }) as never)
            vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: null } } as never)

            await expect(getCancelFlowState()).rejects.toThrow(/ends on its own/)
        })
    })

    it('cancels at the end of the period with the reason in cancellation_details', async () => {
        useDb({ row: paidRow })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(paying() as never)

        await cancelSubscription({ reason: 'too_expensive', comeback: 'maybe', comment: 'Too much for one coworker', check: 'genuine' })

        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', {
            cancel_at_period_end: true,
            cancellation_details: { feedback: 'too_expensive', comment: 'Too much for one coworker' },
            metadata: { cancel_comeback: 'maybe', cancel_reason_check: 'genuine' },
        })
    })

    it('resumes a cancelled subscription, and leaves a running one alone', async () => {
        useDb({ row: paidRow })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(paying({ cancel_at_period_end: true }) as never)
        await resumeSubscription()
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', { cancel_at_period_end: false })

        vi.mocked(stripe.subscriptions.update).mockClear()
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(paying() as never)
        await resumeSubscription()
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    })

    describe('claimRetentionOffer', () => {
        it('mints the base-plan coupon once and stamps the claim on the subscription', async () => {
            useDb({ row: paidRow })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(paying() as never)
            vi.mocked(stripe.coupons.retrieve).mockRejectedValue(Object.assign(new Error('No such coupon'), { code: 'resource_missing' }))
            vi.mocked(stripe.coupons.create).mockResolvedValue({ id: 'rerun_retention_base_1usd_29' } as never)

            await expect(claimRetentionOffer()).resolves.toBe('base_1usd')

            expect(stripe.coupons.create).toHaveBeenCalledWith(expect.objectContaining({ id: 'rerun_retention_base_1usd_29', amount_off: 2800, duration: 'once', applies_to: { products: ['prod_base'] } }))
            const [id, params, options] = vi.mocked(stripe.subscriptions.update).mock.calls[0]
            expect(id).toBe('sub_1')
            expect(params).toMatchObject({ discounts: [{ coupon: 'rerun_retention_base_1usd_29' }], metadata: { retention_offer_claimed_at: expect.any(String) } })
            expect(options).toEqual({ idempotencyKey: 'retention-offer:sub_1' })
        })

        it('reuses the coupon that already exists', async () => {
            useDb({ row: { ...paidRow, subscription_status: 'trialing' } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(paying({ status: 'trialing', trial_end: nowS() + 2 * DAY_S }) as never)
            vi.mocked(stripe.coupons.retrieve).mockResolvedValue({ id: 'rerun_retention_trial_half' } as never)

            await expect(claimRetentionOffer()).resolves.toBe('trial_half')
            expect(stripe.coupons.create).not.toHaveBeenCalled()
        })

        it('refuses a second claim, and never stacks on another discount', async () => {
            useDb({ row: paidRow })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(paying({ metadata: { retention_offer_claimed_at: '2026-09-01T00:00:00Z' } }) as never)
            await expect(claimRetentionOffer()).rejects.toThrow(/no longer available/)

            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(paying({ discounts: ['di_1'] }) as never)
            await expect(claimRetentionOffer()).rejects.toThrow(/no longer available/)

            expect(stripe.subscriptions.update).not.toHaveBeenCalled()
        })
    })

    describe('requestRenewalReminder', () => {
        it('stores the reminder a week before the renewal, for the person who asked', async () => {
            const db = useDb({ row: paidRow })
            m.getServerSession.mockResolvedValue({ user: { id: 'user-1', workspace_id: WORKSPACE_ID } })
            const subscription = paying()
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never)

            const at = await requestRenewalReminder()

            const end = (subscription.items.data[0] as unknown as { current_period_end: number }).current_period_end
            expect(Date.parse(at)).toBe((end - 7 * DAY_S) * 1000)
            expect(db.updates()).toEqual([{ renewal_reminder_at: at, renewal_reminder_user_id: 'user-1' }])
        })

        it('refuses a renewal too close to remind about', async () => {
            useDb({ row: paidRow })
            m.getServerSession.mockResolvedValue({ user: { id: 'user-1', workspace_id: WORKSPACE_ID } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1, end: nowS() + 3 * DAY_S }] }) as never)

            await expect(requestRenewalReminder()).rejects.toThrow(/too soon/)
        })
    })
})

describe('cancelSubscription with a waiting switch', () => {
    it('releases the schedule before setting the cancellation', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        const scheduled = sub({ schedule: 'sub_sched_1', items: [{ price: 'price_base_yearly', quantity: 1 }] })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(scheduled as never).mockResolvedValue({ ...scheduled, schedule: null } as never)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: 'pm_1' } } as never)

        await cancelSubscription({ reason: 'too_expensive', comeback: 'maybe', comment: 'Too much for one coworker', check: 'genuine' })
        expect(stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sub_sched_1')
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', expect.objectContaining({ cancel_at_period_end: true }))
    })
})
