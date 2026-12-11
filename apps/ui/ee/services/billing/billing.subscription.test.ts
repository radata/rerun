// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { PERIOD_END, iso, useDb, sub, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MICROS_PER_USD } from '@/ee/lib/billing/plans'
import { stripe } from '@/ee/lib/billing/stripe'
import { listInvoices, getSubscriptionState } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('getSubscriptionState', () => {
    const row = { stripe_subscription_id: 'sub_1', subscription_status: 'active', current_period_end: '2030-01-01T00:00:00+00:00', max_agents: 5, max_seats: 3, rerun_budget_micros: 5 * MICROS_PER_USD, machine_size: 'small', storage_packs: 0, gifted_storage_gib: 0 }

    it('is null for a workspace without a subscription or without the base plan', async () => {
        useDb({ row: { ...row, stripe_subscription_id: null } })
        await expect(getSubscriptionState()).resolves.toBeNull()

        useDb({ row })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ items: [{ price: 'price_seat', quantity: 1 }] }) as never)
        await expect(getSubscriptionState()).resolves.toBeNull()
    })

    it('reports the held downgrade, the permanent usd discounts, the card and the next invoice', async () => {
        useDb({ row: { ...row, max_agents: null, max_seats: 6, rerun_budget_micros: 40 * MICROS_PER_USD } })
        const subscription = sub({
            items: [{ price: 'price_base_legacy', quantity: 1 }, { price: 'price_seat', quantity: 1 }],
            customer: { id: 'cus_1', invoice_settings: { default_payment_method: { id: 'pm_1', card: { brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2030 } } } },
            discounts: [
                { source: { coupon: { duration: 'forever', currency: 'usd', amount_off: 300 } } },
                { source: { coupon: { duration: 'forever', currency: 'eur', amount_off: 1000 } } },
                { source: { coupon: { duration: 'once', currency: 'usd', amount_off: 1000 } } },
            ],
        }) as unknown as { items: { data: { price: { unit_amount: number } }[] } }
        subscription.items.data[0].price.unit_amount = 2400
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 2400, next_payment_attempt: PERIOD_END, period_end: PERIOD_END } as never)

        await expect(getSubscriptionState()).resolves.toEqual({
            entitled: true,
            status: 'active',
            quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 },
            interval: 'monthly',
            machineSize: 'small',
            machine: null,
            heldMachine: { machineSize: 'small', storagePacks: 0 },
            giftedStorageGib: 0,
            pendingSwitch: null,
            monthlyDiscountCents: 300 + 500,
            addonDiscountCents: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 },
            pendingDowngrade: { rerun_budget_micros: 5 * MICROS_PER_USD },
            periodEnd: '2030-01-01T00:00:00+00:00',
            card: { brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 },
            nextInvoice: { at: iso(PERIOD_END), amountCents: 2400 },
            openInvoice: null,
            hasPaymentMethod: true,
            cancelAtPeriodEnd: false,
            cancelPhase: 'paid',
            retentionOffer: null,
            business: { name: null, country: null, taxId: null },
        })
    })

    it('counts a coupon limited to products only when the subscription holds one of them (RER-705)', async () => {
        useDb({ row })
        const subscription = sub({
            discounts: [
                { source: { coupon: { duration: 'forever', currency: 'usd', amount_off: 900, applies_to: { products: ['prod_linkedin_slot'] } } } },
                { source: { coupon: { duration: 'forever', currency: 'usd', amount_off: 900, applies_to: { products: ['prod_whatsapp_slot'] } } } },
                { source: { coupon: { duration: 'forever', currency: 'usd', amount_off: 500, applies_to: { products: ['prod_base'] } } } },
                { source: { coupon: { duration: 'forever', currency: 'usd', amount_off: 300 } } },
            ],
        }) as unknown as { items: { data: { price: { product: string } }[] } }
        subscription.items.data[0].price.product = 'prod_base'
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 2520, period_end: PERIOD_END } as never)

        const state = await getSubscriptionState()
        expect(state?.monthlyDiscountCents).toBe(500 + 300)
        expect(state?.addonDiscountCents).toEqual({ linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 })
        expect(stripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1', expect.objectContaining({ expand: expect.arrayContaining(['discounts.source.coupon.applies_to']) }))
    })

    it('keeps a coupon limited to a slot the subscription holds apart, for as long as the slot is kept (RER-705)', async () => {
        useDb({ row })
        const subscription = sub({
            items: [{ price: 'price_base', quantity: 1 }, { price: 'price_linkedin_slot', quantity: 1 }],
            discounts: [{ source: { coupon: { duration: 'forever', currency: 'usd', amount_off: 900, applies_to: { products: ['prod_linkedin_slot'] } } } }],
        }) as unknown as { items: { data: { price: { product: string } }[] } }
        subscription.items.data[0].price.product = 'prod_base'
        subscription.items.data[1].price.product = 'prod_linkedin_slot'
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 2900, period_end: PERIOD_END } as never)

        const state = await getSubscriptionState()
        expect(state?.monthlyDiscountCents).toBe(0)
        expect(state?.addonDiscountCents).toEqual({ linkedin_slot: 900, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 })
    })

    it('reads the business name, the billing country and the tax ID off the customer', async () => {
        useDb({ row })
        const taxId = { id: 'txi_1', type: 'eu_vat', value: 'FR12345678901', verification: { status: 'verified' } }
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ customer: { id: 'cus_1', name: 'Acme SAS', address: { country: 'FR' }, tax_ids: { data: [taxId] }, invoice_settings: {} } }) as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 4900, period_end: PERIOD_END } as never)

        const state = await getSubscriptionState()
        expect(state?.business).toEqual({ name: 'Acme SAS', country: 'FR', taxId: { type: 'eu_vat', value: 'FR12345678901', status: 'verified' } })
        expect(stripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1', expect.objectContaining({ expand: expect.arrayContaining(['customer.tax_ids']) }))
    })

    it('reports no coworker downgrade for a workspace still holding agent packs, and no pack in its quantities', async () => {
        useDb({ row: { ...row, max_agents: 20 } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ items: [{ price: 'price_base', quantity: 1 }, { price: 'price_agent_pack', quantity: 3 }] }) as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 5900, period_end: PERIOD_END } as never)

        const state = await getSubscriptionState()
        expect(state).toMatchObject({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, monthlyDiscountCents: 0, pendingDowngrade: {}, nextInvoice: { at: iso(PERIOD_END), amountCents: 5900 } })
        expect(stripe.coupons.retrieve).not.toHaveBeenCalled()
    })

    it('reads the switch to monthly waiting on a schedule, and the open invoice of a failed payment', async () => {
        useDb({ row: { ...row, subscription_status: 'past_due' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'past_due', schedule: 'sub_sched_1', items: [{ price: 'price_base_yearly', quantity: 1 }] }) as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 46800, period_end: PERIOD_END } as never)
        vi.mocked(stripe.invoices.list).mockResolvedValue({ data: [{ amount_due: 46800, created: PERIOD_END - 86_400 }] } as never)
        vi.mocked(stripe.subscriptionSchedules.retrieve).mockResolvedValue({
            phases: [
                { start_date: 1_000, items: [{ price: 'price_base_yearly', quantity: 1 }] },
                { start_date: PERIOD_END, items: [{ price: 'price_base', quantity: 1 }, { price: 'price_agent_pack', quantity: 2 }] },
            ],
        } as never)

        const state = await getSubscriptionState()
        expect(state?.interval).toBe('yearly')
        expect(state?.pendingSwitch).toEqual({ selection: { quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly', machineSize: 'small' }, at: iso(PERIOD_END) })
        expect(state?.openInvoice).toEqual({ amountCents: 46800, createdAt: iso(PERIOD_END - 86_400) })
    })

    it('does not count a trial budget above the plan as a pending downgrade', async () => {
        useDb({ row: { ...row, subscription_status: 'trialing', rerun_budget_micros: 40 * MICROS_PER_USD } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing' }) as never)
        const state = await getSubscriptionState()
        expect(state?.pendingDowngrade).toEqual({})
        expect(state?.hasPaymentMethod).toBe(false)
    })
})

describe('listInvoices', () => {
    it('lists the finalized invoices of the customer', async () => {
        useDb({ row: { stripe_customer_id: 'cus_1' } })
        vi.mocked(stripe.invoices.list).mockResolvedValue({
            data: [
                { id: 'in_1', created: PERIOD_END, total: 4900, status: 'paid', invoice_pdf: 'https://pdf', hosted_invoice_url: 'https://inv' },
                { id: 'in_2', created: PERIOD_END, total: 0, status: 'draft' },
            ],
        } as never)
        await expect(listInvoices()).resolves.toEqual([{ id: 'in_1', createdAt: iso(PERIOD_END), amountCents: 4900, status: 'paid', pdfUrl: 'https://pdf', hostedUrl: 'https://inv', items: [], prorated: false }])
    })
})
