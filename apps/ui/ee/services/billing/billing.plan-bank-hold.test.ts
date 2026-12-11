// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { PERIOD_END, iso, useDb, sub, type ItemSpec, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stripe } from '@/ee/lib/billing/stripe'
import { changePlan, finishPendingPlanChange } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('a plan change the bank holds', () => {
    const HELD = { pending_update: { expires_at: 1 }, latest_invoice: { id: 'in_pending', confirmation_secret: { client_secret: 'pi_1_secret_2', type: 'payment_intent' } } }
    const TO_MONTHLY = { quantities: { linkedin_slot: 0, whatsapp_slot: 2, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' } as const
    const yearly = () => sub({ default_payment_method: 'pm_1', items: [{ price: 'price_base_yearly', quantity: 1, id: 'si_base' }, { price: 'price_whatsapp_slot_yearly', quantity: 1, id: 'si_whatsapp' }] })

    beforeEach(() => {
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: null } } as never)
        vi.mocked(stripe.subscriptionSchedules.create).mockResolvedValue({ id: 'sub_sched_1', phases: [{ start_date: 1_000, end_date: PERIOD_END, discounts: [], items: [{ price: 'price_base_yearly', quantity: 1 }, { price: 'price_whatsapp_slot_yearly', quantity: 2 }] }] } as never)
    })

    it('answers the renewal date of a switch to monthly without scheduling it yet', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(yearly() as never)
        vi.mocked(stripe.subscriptions.update).mockResolvedValue(HELD as never)

        await expect(changePlan(TO_MONTHLY)).resolves.toEqual({ trialEnded: false, switchAt: iso(PERIOD_END), paymentClientSecret: 'pi_1_secret_2' })
        expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_1', {
            items: [{ id: 'si_whatsapp', quantity: 2 }],
            proration_behavior: 'always_invoice',
            metadata: { plan_change_after_payment: JSON.stringify({ ...TO_MONTHLY, machineSize: 'small' }) },
            payment_behavior: 'pending_if_incomplete',
            expand: ['latest_invoice.confirmation_secret'],
        })
        expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
    })

    describe('finishPendingPlanChange', () => {
        const held = (selection: object, fields: Record<string, unknown> & { items?: ItemSpec[] } = {}) => {
            const applied = sub({ ...fields, metadata: { workspace_id: '7', plan: 'base', plan_change_after_payment: JSON.stringify(selection) } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(applied as never)
            return applied
        }

        it('applies the decreases the paid increase was waiting on, then forgets the selection', async () => {
            const applied = held({ quantities: { linkedin_slot: 1, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' }, {
                items: [{ price: 'price_base', quantity: 1 }, { price: 'price_whatsapp_slot', quantity: 1, id: 'si_whatsapp' }, { price: 'price_linkedin_slot', quantity: 1, id: 'si_linkedin' }],
            })

            await finishPendingPlanChange(applied)
            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([
                ['sub_1', { items: [{ id: 'si_whatsapp', deleted: true }], proration_behavior: 'none' }],
                ['sub_1', { metadata: { plan_change_after_payment: '' } }],
            ])
            expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
        })

        it('schedules the switch to monthly the paid increase was waiting on', async () => {
            const applied = held(TO_MONTHLY, { items: [{ price: 'price_base_yearly', quantity: 1, id: 'si_base' }, { price: 'price_whatsapp_slot_yearly', quantity: 2, id: 'si_whatsapp' }] })

            await finishPendingPlanChange(applied)
            expect(stripe.subscriptionSchedules.create).toHaveBeenCalledWith({ from_subscription: 'sub_1' })
            expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_1', expect.objectContaining({ end_behavior: 'release' }))
            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { metadata: { plan_change_after_payment: '' } }]])
        })

        it('schedules nothing twice when a first delivery already did', async () => {
            const applied = held(TO_MONTHLY, { schedule: 'sub_sched_1', items: [{ price: 'price_base_yearly', quantity: 1, id: 'si_base' }, { price: 'price_whatsapp_slot_yearly', quantity: 2, id: 'si_whatsapp' }] })

            await finishPendingPlanChange(applied)
            expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { metadata: { plan_change_after_payment: '' } }]])
        })

        it('does nothing for a subscription that carries no selection', async () => {
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub() as never)
            await finishPendingPlanChange(sub())
            expect(stripe.subscriptions.update).not.toHaveBeenCalled()
        })

        it('ignores a selection it cannot read', async () => {
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ metadata: { plan_change_after_payment: '{"quantities":{"whatsapp_slot":-1}}' } }) as never)
            await finishPendingPlanChange(sub())
            expect(stripe.subscriptions.update).not.toHaveBeenCalled()
        })

        it('never touches a template subscription', async () => {
            await finishPendingPlanChange(sub({ metadata: { kind: 'template_purchase' } }))
            expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled()
        })
    })
})
