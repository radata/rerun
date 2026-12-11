// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { PERIOD_END, iso, useDb, sub, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stripe } from '@/ee/lib/billing/stripe'
import { previewPlanChange, previewSubscriptionUpdate } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('previewSubscriptionUpdate', () => {
    const editable = { stripe_subscription_id: 'sub_1', subscription_status: 'active' }

    it('quotes nothing for a decrease only', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ items: [{ price: 'price_base', quantity: 1 }, { price: 'price_whatsapp_slot', quantity: 2 }] }) as never)
        await expect(previewSubscriptionUpdate({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 } })).resolves.toBeNull()
        expect(stripe.invoices.createPreview).not.toHaveBeenCalled()
    })

    it('quotes only the proration lines of a mid-cycle increase, tax included', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub() as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({
            lines: {
                data: [
                    { amount: 500, taxes: [{ amount: 100 }], parent: { subscription_item_details: { proration: true } } },
                    { amount: 5900, taxes: [{ amount: 1180 }], parent: { subscription_item_details: { proration: false } } },
                ],
            },
        } as never)

        await expect(previewSubscriptionUpdate({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 } })).resolves.toEqual({ dueTodayCents: 600, taxCents: 100, taxIncluded: true, nextRenewalIso: iso(PERIOD_END) })
        expect(vi.mocked(stripe.invoices.createPreview).mock.calls[0][0]).toMatchObject({ subscription_details: { proration_behavior: 'always_invoice' } })
    })

    it('quotes nothing it cannot name when no proration line comes back', async () => {
        useDb({ row: editable })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub() as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ lines: { data: [{ amount: 5900, parent: null }] } } as never)
        await expect(previewSubscriptionUpdate({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 } })).resolves.toBeNull()
    })

    it('quotes the whole invoice when the increase ends a trial', async () => {
        useDb({ row: { ...editable, subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing', automatic_tax: { enabled: false } }) as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 5900, total_taxes: [] } as never)

        await expect(previewSubscriptionUpdate({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 } })).resolves.toEqual({ dueTodayCents: 5900, taxCents: 0, taxIncluded: false, nextRenewalIso: iso(PERIOD_END) })
        expect(vi.mocked(stripe.invoices.createPreview).mock.calls[0][0]).toMatchObject({ subscription_details: { proration_behavior: 'none', trial_end: 'now' } })
    })
})

describe('previewPlanChange', () => {
    it('quotes a switch to yearly as the whole invoice, with the unused month given back', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ items: [{ price: 'price_base', quantity: 1, id: 'si_base' }] }) as never)
        vi.mocked(stripe.invoices.createPreview).mockResolvedValue({
            amount_due: 39155,
            total_taxes: [],
            lines: { data: [{ amount: -7645, parent: { subscription_item_details: { proration: true } } }, { amount: 46800, parent: { subscription_item_details: { proration: false } } }] },
        } as never)

        await expect(previewPlanChange({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })).resolves.toEqual({
            kind: 'switch_now',
            dueTodayCents: 39155,
            taxCents: 0,
            taxIncluded: true,
            nextRenewalIso: iso(PERIOD_END),
            unusedCreditCents: 7645,
        })
    })

    it('quotes nothing for a switch to monthly at unchanged agents', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ items: [{ price: 'price_base_yearly', quantity: 1 }] }) as never)
        await expect(previewPlanChange({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).resolves.toBeNull()
    })
})
