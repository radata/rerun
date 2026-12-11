// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { m, WORKSPACE_ID, PERIOD_END, iso, useDb, sub, type ItemSpec, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MICROS_PER_USD } from '@/ee/lib/billing/plans'
import { stripe } from '@/ee/lib/billing/stripe'
import { applySubscriptionToWorkspace, changePlan, createPlanCheckoutSession, previewPlanChange, getSubscriptionState } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('the machine size and the storage packs', () => {
    const editable = { stripe_subscription_id: 'sub_1', subscription_status: 'active' }
    const UPDATE_WITH_PAYMENT = { payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice.confirmation_secret'] }
    const on = (...items: ItemSpec[]) => sub({ default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1, id: 'si_base' }, ...items] })
    const select = (machineSize: 'small' | 'medium' | 'large', storage_pack = 0, interval: 'monthly' | 'yearly' = 'monthly') => ({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack }, interval, machineSize })

    beforeEach(() => {
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: null } } as never)
    })

    describe('applySubscriptionToWorkspace', () => {
        const row = { current_period_end: iso(PERIOD_END), subscription_status: 'active', max_agents: null, max_seats: null, rerun_budget_micros: 5 * MICROS_PER_USD }

        it('writes the size and the storage the subscription pays for', async () => {
            const db = useDb({ row: { ...row, machine_size: 'small', storage_packs: 0 } })
            await applySubscriptionToWorkspace(on({ price: 'price_machine_large', quantity: 1 }, { price: 'price_storage_pack', quantity: 2 }))
            expect(db.updates()[0]).toMatchObject({ machine_size: 'large', storage_packs: 2 })
        })

        it('holds a smaller size and fewer packs until the period advances', async () => {
            const db = useDb({ row: { ...row, machine_size: 'large', storage_packs: 3 } })
            await applySubscriptionToWorkspace(on({ price: 'price_machine_medium', quantity: 1 }, { price: 'price_storage_pack', quantity: 1 }))
            expect(db.updates()[0]).toMatchObject({ machine_size: 'large', storage_packs: 3 })
        })

        it('lands the smaller size at the renewal', async () => {
            const db = useDb({ row: { ...row, current_period_end: iso(PERIOD_END - 30 * 86_400), machine_size: 'large', storage_packs: 3 } })
            await applySubscriptionToWorkspace(on({ price: 'price_machine_medium', quantity: 1 }))
            expect(db.updates()[0]).toMatchObject({ machine_size: 'medium', storage_packs: 0 })
        })

        it('reads an unknown size in the column as the included one and still grows on a larger one', async () => {
            const db = useDb({ row: { ...row, machine_size: 'xl', storage_packs: 0 } })
            await applySubscriptionToWorkspace(on({ price: 'price_machine_medium_yearly', quantity: 1 }))
            expect(db.updates()[0]).toMatchObject({ machine_size: 'medium' })
        })
    })

    describe('changePlan', () => {
        it('swaps the price of the machine item for a larger size, billed for the rest of the period', async () => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_medium', quantity: 1, id: 'si_machine' }) as never)

            await changePlan(select('large'))

            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { items: [{ id: 'si_machine', price: 'price_machine_large', quantity: 1 }], proration_behavior: 'always_invoice', ...UPDATE_WITH_PAYMENT }]])
        })

        it('swaps it for a smaller size billed to nobody, landing at the renewal', async () => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_large', quantity: 1, id: 'si_machine' }) as never)

            await changePlan(select('medium'))

            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { items: [{ id: 'si_machine', price: 'price_machine_medium', quantity: 1 }], proration_behavior: 'none' }]])
        })

        it('adds the item to the included size and deletes it to go back to it', async () => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(on() as never)
            await changePlan(select('medium'))
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce(on({ price: 'price_machine_medium', quantity: 1, id: 'si_machine' }) as never)
            await changePlan(select('small'))

            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([
                ['sub_1', { items: [{ price: 'price_machine_medium', quantity: 1 }], proration_behavior: 'always_invoice', ...UPDATE_WITH_PAYMENT }],
                ['sub_1', { items: [{ id: 'si_machine', deleted: true }], proration_behavior: 'none' }],
            ])
        })

        it('keeps the size and the storage a selection leaves out', async () => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_large', quantity: 1, id: 'si_machine' }, { price: 'price_storage_pack', quantity: 2, id: 'si_storage' }) as never)

            await changePlan({ quantities: { linkedin_slot: 1, whatsapp_slot: 0, slack_slot: 0 }, interval: 'monthly' })

            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { items: [{ price: 'price_linkedin_slot', quantity: 1 }], proration_behavior: 'always_invoice', ...UPDATE_WITH_PAYMENT }]])
        })

        it('adds storage packs as a quantity, and refuses more than ten', async () => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_storage_pack', quantity: 2, id: 'si_storage' }) as never)

            await expect(changePlan(select('small', 11))).rejects.toThrow('Invalid add-on quantity.')
            await changePlan(select('small', 4))

            expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { items: [{ id: 'si_storage', quantity: 4 }], proration_behavior: 'always_invoice', ...UPDATE_WITH_PAYMENT }]])
        })

        it('ends a trial with the storage picked during it', async () => {
            useDb({ row: { ...editable, subscription_status: 'trialing' } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing', default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1, id: 'si_base' }] }) as never)

            await expect(changePlan(select('small', 1))).resolves.toMatchObject({ trialEnded: true })
            expect(vi.mocked(stripe.subscriptions.update).mock.calls[0]?.[1]).toMatchObject({ items: [{ id: 'si_base' }, { price: 'price_storage_pack', quantity: 1 }], trial_end: 'now' })
        })

        it('refuses a size nobody sells', async () => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on() as never)
            await expect(changePlan({ ...select('small'), machineSize: 'xl' as never })).rejects.toThrow('Invalid machine size.')
        })

        it('moves the machine item onto the yearly price with the rest of the plan', async () => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_medium', quantity: 1, id: 'si_machine' }, { price: 'price_storage_pack', quantity: 1, id: 'si_storage' }) as never)

            await changePlan(select('large', 1, 'yearly'))

            expect(vi.mocked(stripe.subscriptions.update).mock.calls[0]![1]).toMatchObject({
                items: [
                    { id: 'si_base', price: 'price_base_yearly', quantity: 1 },
                    { id: 'si_machine', price: 'price_machine_large_yearly', quantity: 1 },
                    { id: 'si_storage', price: 'price_storage_pack_yearly', quantity: 1 },
                ],
                proration_behavior: 'always_invoice',
            })
        })
    })

    describe('getSubscriptionState', () => {
        it('reads the size the subscription pays for and the larger one held until the renewal', async () => {
            useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active', current_period_end: iso(PERIOD_END), rerun_budget_micros: 5 * MICROS_PER_USD, machine_size: 'large', storage_packs: 2 } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_medium', quantity: 1 }) as never)
            vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 4900, period_end: PERIOD_END } as never)

            const state = await getSubscriptionState()

            expect(state).toMatchObject({ machineSize: 'medium', quantities: { storage_pack: 0 }, pendingDowngrade: { machine_size: 'medium', storage_packs: 0 } })
        })

        it('reads what the machine has right now beside what is paid for', async () => {
            useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active', current_period_end: iso(PERIOD_END), rerun_budget_micros: 5 * MICROS_PER_USD, machine_size: 'large', storage_packs: 0 } })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_large', quantity: 1 }) as never)
            vi.mocked(stripe.invoices.createPreview).mockResolvedValue({ amount_due: 9900, period_end: PERIOD_END } as never)
            m.readMachine.mockResolvedValue({ size: 'small', diskGib: 20, usedDiskGib: 6 })

            await expect(getSubscriptionState()).resolves.toMatchObject({ machineSize: 'large', machine: { size: 'small', diskGib: 20, usedDiskGib: 6 } })
            expect(m.readMachine).toHaveBeenCalledWith(WORKSPACE_ID)
        })
    })

    describe('a machine made smaller', () => {
        beforeEach(() => {
            useDb({ row: editable })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_large', quantity: 1, id: 'si_machine' }) as never)
        })

        it('is refused while what the machine holds would fill the smaller disk', async () => {
            m.readMachine.mockResolvedValue({ size: 'large', diskGib: 150, usedDiskGib: 55 })
            await expect(changePlan(select('medium'))).rejects.toThrow('Your machine holds 55 GB, too much for a 60 GB disk. Free some space first.')
            await expect(previewPlanChange(select('medium'))).rejects.toThrow(/too much for a 60 GB disk/)
            expect(stripe.subscriptions.update).not.toHaveBeenCalled()
        })

        it('goes through when it fits, or when the machine never reported its disk', async () => {
            m.readMachine.mockResolvedValueOnce({ size: 'large', diskGib: 150, usedDiskGib: 40 })
            await changePlan(select('medium'))
            m.readMachine.mockResolvedValueOnce({ size: 'large', diskGib: 150, usedDiskGib: null })
            await changePlan(select('small'))
            expect(stripe.subscriptions.update).toHaveBeenCalledTimes(2)
        })

        it('counts the storage the team gave the workspace in the smaller disk', async () => {
            useDb({ row: { ...editable, gifted_storage_gib: 10 } })
            m.readMachine.mockResolvedValue({ size: 'large', diskGib: 160, usedDiskGib: 50 })
            await expect(changePlan(select('medium'))).resolves.toBeTruthy()
            m.readMachine.mockResolvedValue({ size: 'large', diskGib: 160, usedDiskGib: 55 })
            await expect(changePlan(select('medium'))).rejects.toThrow('Your machine holds 55 GB, too much for a 70 GB disk. Free some space first.')
        })

        it('reads nothing off the machine for a larger size', async () => {
            m.readMachine.mockResolvedValue({ size: 'medium', diskGib: 60, usedDiskGib: 59 })
            vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(on({ price: 'price_machine_medium', quantity: 1, id: 'si_machine' }) as never)
            await expect(changePlan(select('large'))).resolves.toBeTruthy()
        })
    })

    it('asks for the machine to be brought to what the subscription pays for, every time it is synced', async () => {
        useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'active', max_agents: null, max_seats: null, rerun_budget_micros: 5 * MICROS_PER_USD, machine_size: 'small', storage_packs: 0 } })
        await applySubscriptionToWorkspace(on({ price: 'price_machine_medium', quantity: 1 }))
        expect(m.applyMachineSize).toHaveBeenCalledWith(WORKSPACE_ID)
    })

    describe('createPlanCheckoutSession', () => {
        it('sells a size and storage once the trial is spent, and only the base plan on a trial', async () => {
            vi.mocked(stripe.subscriptions.list).mockResolvedValue({ data: [] } as never)
            vi.mocked(stripe.checkout.sessions.create).mockResolvedValue({ id: 'cs_1', client_secret: 'secret_1' } as never)
            vi.mocked(stripe.customers.retrieve).mockResolvedValue({ email: 'a@b.co' } as never)
            useDb({ row: { stripe_customer_id: 'cus_1', trial_ends_at: '2026-01-01', subscription_status: 'canceled' } })
            await createPlanCheckoutSession(select('large', 2))
            useDb({ row: { stripe_customer_id: 'cus_1', trial_ends_at: null, subscription_status: null } })
            await createPlanCheckoutSession(select('large', 2))

            const [spent, trial] = vi.mocked(stripe.checkout.sessions.create).mock.calls.map(([params]) => params!.line_items)
            expect(spent).toEqual([
                { price: 'price_base', quantity: 1 },
                { price: 'price_machine_large', quantity: 1 },
                { price: 'price_storage_pack', quantity: 2 },
            ])
            expect(trial).toEqual([{ price: 'price_base', quantity: 1 }])
        })
    })
})

describe('taking back a size this period already paid for', () => {
    const subscription = sub({ default_payment_method: 'pm_1', items: [{ price: 'price_base', quantity: 1, id: 'si_base' }, { price: 'price_machine_medium', quantity: 1, id: 'si_machine' }] })
    const LARGE = { quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly', machineSize: 'large' } as const

    beforeEach(() => {
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ invoice_settings: { default_payment_method: null } } as never)
    })

    it('bills nothing to go back to the size the workspace still holds until the renewal', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active', machine_size: 'large', storage_packs: 0 } })

        await expect(changePlan(LARGE)).resolves.toEqual({ trialEnded: false, switchAt: null, paymentClientSecret: null })
        await expect(previewPlanChange(LARGE)).resolves.toBeNull()
        expect(vi.mocked(stripe.subscriptions.update).mock.calls).toEqual([['sub_1', { items: [{ id: 'si_machine', price: 'price_machine_large', quantity: 1 }], proration_behavior: 'none' }]])
    })

    it('bills a size past the one it holds as any other increase', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'active', machine_size: 'medium', storage_packs: 0 } })

        await changePlan(LARGE)
        expect(vi.mocked(stripe.subscriptions.update).mock.calls[0]![1]).toMatchObject({ proration_behavior: 'always_invoice', payment_behavior: 'pending_if_incomplete' })
    })
})
