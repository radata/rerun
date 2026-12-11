// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { PERIOD_END, iso, useDb, sub, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stripe } from '@/ee/lib/billing/stripe'
import { changePlan, planChangeKind } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('changePlan on the same interval', () => {
    const editable = { stripe_subscription_id: 'sub_1', subscription_status: 'active' }
    const current = sub({
        default_payment_method: 'pm_1',
        items: [
            { price: 'price_base', quantity: 1 },
            { price: 'price_agent_pack', quantity: 2, id: 'si_agent' },
            { price: 'price_whatsapp_slot', quantity: 1, id: 'si_whatsapp' },
        ],
    })

    beforeEach(() => {
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(current as never)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: null } } as never)
    })

    it('refuses a negative or fractional quantity before touching anything', async () => {
        useDb({ row: editable })
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: -1, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('Invalid add-on quantity.')
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 1.5, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('Invalid add-on quantity.')
        expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled()
    })

    // A decrease bills nothing back: deleting the legacy pack here would lose the unused part of the
    // period, which the migration script credits when it removes the item.
    it('bills an increase today and leaves a legacy agent pack for the migration to credit', async () => {
        useDb({ row: editable })
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 2, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).resolves.toEqual({ trialEnded: false, switchAt: null, paymentClientSecret: null })

        expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([
            ['sub_1', { items: [{ id: 'si_whatsapp', quantity: 2 }], proration_behavior: 'always_invoice', payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'] }],
        ])
    })

    const MIXED = { quantities: { linkedin_slot: 1, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' } as const
    const HELD = { pending_update: { expires_at: 1 }, latest_invoice: { id: 'in_pending', confirmation_secret: { client_secret: 'pi_1_secret_2', type: 'payment_intent' } } }

    it('bills the increases before applying the decreases, which forget the selection they carried', async () => {
        useDb({ row: editable })
        await expect(changePlan(MIXED)).resolves.toEqual({ trialEnded: false, switchAt: null, paymentClientSecret: null })

        expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([
            ['sub_1', { items: [{ price: 'price_linkedin_slot', quantity: 1 }], proration_behavior: 'always_invoice', metadata: { plan_change_after_payment: JSON.stringify({ ...MIXED, machineSize: 'small' }) }, payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'] }],
            ['sub_1', { items: [{ id: 'si_whatsapp', deleted: true }], proration_behavior: 'none', metadata: { plan_change_after_payment: '' } }],
        ])
    })

    it('applies the decreases alone without writing any selection', async () => {
        useDb({ row: editable })
        await changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })
        expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { items: [{ id: 'si_whatsapp', deleted: true }], proration_behavior: 'none' }]])
    })

    it('leaves the decreases to the webhook while the bank holds the increase', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.update).mockResolvedValue(HELD as never)

        await expect(changePlan(MIXED)).resolves.toEqual({ trialEnded: false, switchAt: null, paymentClientSecret: 'pi_1_secret_2' })
        expect(stripe.subscriptions.update).toHaveBeenCalledOnce()
        expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith('pi_1')
    })

    it("refuses a declined card in the card's own words, nothing applied", async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.update).mockResolvedValue(HELD as never)
        vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue({ status: 'requires_payment_method', last_payment_error: { type: 'card_error', message: 'Your card was declined.' } } as never)

        await expect(changePlan(MIXED)).rejects.toThrow('Your card was declined.')
        expect(stripe.subscriptions.update).toHaveBeenCalledOnce()
    })

    it('words any other refusal itself', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.update).mockResolvedValue(HELD as never)
        vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue({ status: 'requires_payment_method', last_payment_error: { type: 'invalid_request_error', message: 'The PaymentIntent is in an unexpected state.' } } as never)

        await expect(changePlan(MIXED)).rejects.toThrow("We couldn't charge your card. Nothing was charged, try again or change your card.")
    })

    it('ends a trial on the spot with nothing else changed, the start-Pro-now path', async () => {
        useDb({ row: { ...editable, subscription_status: 'trialing' } })
        const trial = sub({ status: 'trialing', default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1 }] })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(trial as never)

        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).resolves.toEqual({ trialEnded: true, switchAt: null, paymentClientSecret: null })
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', {
            items: [{ id: 'si_price_base', price: 'price_base', quantity: 1 }],
            trial_end: 'now',
            proration_behavior: 'none',
            payment_behavior: 'pending_if_incomplete',
            expand: ['latest_invoice.confirmation_secret'],
        })
    })

    it('refuses to end a trial early without a card, or once it is set to cancel', async () => {
        useDb({ row: { ...editable, subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(sub({ status: 'trialing', default_payment_method: null }) as never)
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('Add a payment method first.')
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(sub({ status: 'trialing', default_payment_method: 'pm_1', cancel_at_period_end: true }) as never)
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow(/set to cancel/)
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    })

    it('ends a trial on the spot with the whole plan picked, dropping a legacy agent pack', async () => {
        useDb({ row: { ...editable, subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ ...current, status: 'trialing' } as never)

        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).resolves.toEqual({ trialEnded: true, switchAt: null, paymentClientSecret: null })
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', {
            items: [
                { id: 'si_price_base', price: 'price_base', quantity: 1 },
                { id: 'si_agent', deleted: true },
                { id: 'si_whatsapp', price: 'price_whatsapp_slot', quantity: 1 },
            ],
            trial_end: 'now',
            proration_behavior: 'none',
            payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'],
        })
    })

    it('ends a trial on the spot with a larger machine and storage, billed with the plan', async () => {
        useDb({ row: { ...editable, subscription_status: 'trialing' } })
        const trial = sub({ status: 'trialing', default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1 }] })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(trial as never)

        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 1 }, interval: 'monthly', machineSize: 'medium' })).resolves.toEqual({ trialEnded: true, switchAt: null, paymentClientSecret: null })
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', {
            items: [
                { id: 'si_price_base', price: 'price_base', quantity: 1 },
                { price: 'price_machine_medium', quantity: 1 },
                { price: 'price_storage_pack', quantity: 1 },
            ],
            trial_end: 'now',
            proration_behavior: 'none',
            payment_behavior: 'pending_if_incomplete',
            expand: ['latest_invoice.confirmation_secret'],
        })
    })

    it('refuses a larger machine during a trial without a card', async () => {
        useDb({ row: { ...editable, subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing', default_payment_method: null, items: [{ price: 'price_base', quantity: 1 }] }) as never)
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly', machineSize: 'large' })).rejects.toThrow('Add a payment method first.')
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    })

    it('hands the browser the invoice secret when the bank asks for 3-D Secure', async () => {
        useDb({ row: { ...editable, subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ ...current, status: 'trialing' } as never)
        vi.mocked(stripe.subscriptions.update).mockResolvedValue({
            pending_update: { expires_at: 1 },
            latest_invoice: { id: 'in_pending', confirmation_secret: { client_secret: 'pi_1_secret_2', type: 'payment_intent' } },
        } as never)

        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).resolves.toEqual({
            trialEnded: true,
            switchAt: null,
            paymentClientSecret: 'pi_1_secret_2',
        })
    })

    it('refuses an increase without a payment method', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ ...current, default_payment_method: null } as never)
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 2, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('Add a payment method first.')
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    })

    it('accepts a card held on the customer rather than the subscription', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ ...current, default_payment_method: null } as never)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: 'pm_c' } } as never)
        await changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 2, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })
        expect(stripe.subscriptions.update).toHaveBeenCalledOnce()
    })

    it('lets a decrease through without a payment method', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ ...current, default_payment_method: null } as never)
        await changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', { items: [{ id: 'si_whatsapp', deleted: true }], proration_behavior: 'none' })
    })

    it('refuses a workspace without a plan subscription', async () => {
        useDb({ row: { stripe_subscription_id: null, subscription_status: null } })
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow(/Subscribe first/)
    })

    it('refuses a subscription that is not active or trialing', async () => {
        useDb({ row: { ...editable, subscription_status: 'past_due' } })
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('Your subscription is not active.')
    })

    it('refuses to edit a template subscription or one without the base plan', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(sub({ metadata: { kind: 'template_purchase' } }) as never)
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('No plan subscription found.')
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(sub({ items: [{ price: 'price_agent_pack', quantity: 1 }] }) as never)
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('No plan subscription found.')
    })
})

describe('planChangeKind', () => {
    it('routes a selection by status and interval', () => {
        expect(planChangeKind('trialing', 'monthly', 'yearly')).toBe('end_trial')
        expect(planChangeKind('active', 'monthly', 'monthly')).toBe('same_interval')
        expect(planChangeKind('active', 'monthly', 'yearly')).toBe('switch_now')
        expect(planChangeKind('active', 'yearly', 'monthly')).toBe('switch_at_renewal')
    })
})

describe('changePlan', () => {
    const monthly = sub({
        default_payment_method: 'pm_1',
        items: [
            { price: 'price_base', quantity: 1, id: 'si_base' },
            { price: 'price_agent_pack', quantity: 2, id: 'si_agent' },
            { price: 'price_seat', quantity: 1, id: 'si_seat' },
        ],
    })

    beforeEach(() => {
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: null } } as never)
    })

    it('moves a workspace still on $49 onto the list price when it switches interval', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing', default_payment_method: 'pm_1', items: [{ price: 'price_base_49', quantity: 1, id: 'si_base' }] }) as never)

        await changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })

        expect(vi.mocked(stripe.subscriptions.update).mock.calls[0][1]).toMatchObject({ items: [{ id: 'si_base', price: 'price_base_yearly', quantity: 1 }] })
    })

    it('ends a trial with the whole new plan billed today', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ ...monthly, status: 'trialing' } as never)

        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })).resolves.toEqual({ trialEnded: true, switchAt: null, paymentClientSecret: null })
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', {
            items: [
                { id: 'si_base', price: 'price_base_yearly', quantity: 1 },
                { id: 'si_agent', deleted: true },
                { id: 'si_seat', deleted: true },
            ],
            trial_end: 'now',
            proration_behavior: 'none',
            payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'],
        })
    })

    it('drops a legacy recurring credit pack with the old interval, the credit it bought kept out of the plan', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(
            sub({ default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1, id: 'si_base' }, { price: 'price_credit_pack', quantity: 3, id: 'si_credit_pack' }] }) as never,
        )

        await changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', {
            items: [
                { id: 'si_base', price: 'price_base_yearly', quantity: 1 },
                { id: 'si_credit_pack', deleted: true },
            ],
            proration_behavior: 'always_invoice',
            payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'],
        })
    })

    it('refuses to end a trial without a card', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ ...monthly, status: 'trialing', default_payment_method: null } as never)
        await expect(changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow('Add a payment method first.')
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    })

    it('starts the year today on a switch from monthly, the unused month prorated', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(monthly as never)

        await changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', {
            items: [
                { id: 'si_base', price: 'price_base_yearly', quantity: 1 },
                { id: 'si_agent', deleted: true },
                { id: 'si_seat', deleted: true },
                { price: 'price_whatsapp_slot_yearly', quantity: 1 },
            ],
            proration_behavior: 'always_invoice',
            payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'],
        })
    })

    // A phase discount read back carries every reference it has; written back it takes exactly one.
    it.each([
        { name: 'the discount already on the subscription', read: { discount: 'di_1', coupon: 'co_1', promotion_code: 'promo_1' }, written: { discount: 'di_1' } },
        { name: 'the promotion code when the discount has no id', read: { discount: null, coupon: { id: 'co_1' }, promotion_code: { id: 'promo_1' } }, written: { promotion_code: 'promo_1' } },
        { name: 'the coupon alone', read: { discount: null, coupon: 'co_1', promotion_code: null }, written: { coupon: 'co_1' } },
    ])('keeps the paid year on a switch to monthly, billing more slots today, dropping a legacy pack at the renewal and carrying $name', async ({ read, written }) => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        const yearly = sub({
            default_payment_method: 'pm_1',
            items: [
                { price: 'price_base_yearly', quantity: 1, id: 'si_base' },
                { price: 'price_agent_pack_yearly', quantity: 1, id: 'si_agent' },
                { price: 'price_whatsapp_slot_yearly', quantity: 1, id: 'si_whatsapp' },
            ],
        })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(yearly as never)
        vi.mocked(stripe.subscriptionSchedules.create).mockResolvedValue({
            id: 'sub_sched_1',
            phases: [
                {
                    start_date: 1_000,
                    end_date: PERIOD_END,
                    discounts: [read],
                    items: [
                        { price: 'price_base_yearly', quantity: 1 },
                        { price: 'price_agent_pack_yearly', quantity: 1 },
                        { price: 'price_whatsapp_slot_yearly', quantity: 2 },
                    ],
                },
            ],
        } as never)

        const toMonthly = { quantities: { linkedin_slot: 0, whatsapp_slot: 2, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' } as const
        await expect(changePlan(toMonthly)).resolves.toEqual({ trialEnded: false, switchAt: iso(PERIOD_END), paymentClientSecret: null })

        expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([
            ['sub_1', { items: [{ id: 'si_whatsapp', quantity: 2 }], proration_behavior: 'always_invoice', metadata: { plan_change_after_payment: JSON.stringify({ ...toMonthly, machineSize: 'small' }) }, payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'] }],
            ['sub_1', { proration_behavior: 'none', metadata: { plan_change_after_payment: '' } }],
        ])
        expect(stripe.subscriptionSchedules.create).toHaveBeenCalledWith({ from_subscription: 'sub_1' })
        expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_1', {
            end_behavior: 'release',
            phases: [
                {
                    items: [
                        { price: 'price_base_yearly', quantity: 1 },
                        { price: 'price_agent_pack_yearly', quantity: 1 },
                        { price: 'price_whatsapp_slot_yearly', quantity: 2 },
                    ],
                    discounts: [written],
                    start_date: 1_000,
                    end_date: PERIOD_END,
                },
                { items: [{ price: 'price_base', quantity: 1 }, { price: 'price_whatsapp_slot', quantity: 2 }], duration: { interval: 'month', interval_count: 1 }, proration_behavior: 'none' },
            ],
        })
    })

    it('releases a waiting switch before any other change', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        const scheduled = sub({ schedule: 'sub_sched_1', default_payment_method: 'pm_1', items: [{ price: 'price_base_yearly', quantity: 1, id: 'si_base' }] })
        const released = { ...scheduled, schedule: null }
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(scheduled as never).mockResolvedValue(released as never)

        await changePlan({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })
        expect(stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sub_sched_1')
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', { items: [{ price: 'price_whatsapp_slot_yearly', quantity: 1 }], proration_behavior: 'always_invoice', payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'] })
    })
})
