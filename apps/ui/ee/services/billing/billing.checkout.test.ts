// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { m, WORKSPACE_ID, useDb, sub, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PHONE_REQUIRED_MESSAGE } from '@/lib/phone/verification'
import { stripe } from '@/ee/lib/billing/stripe'
import { fakeSupabase } from '@/test/supabase-fake'
import { TRIAL_DAYS } from '@rerun/contracts'
import { acceptPlanTerms, checkoutPaymentMethodId, completeCardSetupSession, createPlanCardSetupSession, createPlanCheckoutSession, updatePlanCheckoutSession, readCheckoutOutcome, syncStripeCustomerEmail } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('readCheckoutOutcome', () => {
    it('refuses a session opened by another workspace', async () => {
        useDb({ row: { subscription_status: 'active' } })
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue({ metadata: { workspace_id: '99' } } as never)
        await expect(readCheckoutOutcome('cs_1')).rejects.toThrow(/another workspace/)
    })

    it('reports an entitled workspace', async () => {
        useDb({ row: { subscription_status: 'trialing', trial_ends_at: '2026-10-01T00:00:00Z' } })
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue({ status: 'complete', metadata: { workspace_id: '7' } } as never)
        await expect(readCheckoutOutcome('cs_1')).resolves.toEqual({ state: 'entitled' })
    })

    it('reports a trial refused for a reused card', async () => {
        useDb({ row: { subscription_status: 'canceled', trial_ends_at: '2026-10-01T00:00:00Z' } })
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue({ status: 'complete', metadata: { workspace_id: '7' } } as never)
        await expect(readCheckoutOutcome('cs_1')).resolves.toEqual({ state: 'trial_refused' })
    })

    it('waits while the webhook has not landed', async () => {
        useDb({ row: { subscription_status: null, trial_ends_at: null } })
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue({ status: 'complete', metadata: { workspace_id: '7' } } as never)
        await expect(readCheckoutOutcome('cs_1')).resolves.toEqual({ state: 'pending' })
    })
})

describe('createPlanCheckoutSession', () => {
    const FRESH_WORKSPACE = { id: WORKSPACE_ID, name: 'Acme', trial_ends_at: null, subscription_status: null, stripe_customer_id: 'cus_1', stripe_subscription_id: null }
    const BASE_SELECTION = { quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' } as const

    beforeEach(() => {
        vi.mocked(stripe.subscriptions.list).mockResolvedValue({ data: [] } as never)
        vi.mocked(stripe.checkout.sessions.create).mockResolvedValue({ id: 'cs_1', client_secret: 'secret_1' } as never)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ email: 'a@b.co' } as never)
    })

    it('turns away an account that still owes its phone number, before anything reaches Stripe', async () => {
        useDb({ row: { ...FRESH_WORKSPACE, stripe_customer_id: null } })
        m.isPhoneStepPending.mockResolvedValueOnce(true)
        await expect(createPlanCheckoutSession(BASE_SELECTION)).rejects.toThrow(PHONE_REQUIRED_MESSAGE)
        expect(stripe.customers.create).not.toHaveBeenCalled()
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })

    it.each(['lifetime', 'lifetime_restricted'])('turns away a workspace on the %s plan, before anything reaches Stripe', async plan => {
        useDb({ row: { ...FRESH_WORKSPACE, plan, subscription_status: 'active', stripe_customer_id: null } })
        await expect(createPlanCheckoutSession(BASE_SELECTION)).rejects.toThrow('This workspace is on the lifetime plan.')
        expect(stripe.customers.create).not.toHaveBeenCalled()
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })

    it('lends the placeholder of a phone account to a customer without an email', async () => {
        useDb({ row: FRESH_WORKSPACE })
        m.getServerSession.mockResolvedValue({ session: { email: '393480000000@phone.rerun.build' } })
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ email: null } as never)
        await createPlanCheckoutSession(BASE_SELECTION)
        expect(stripe.customers.update).toHaveBeenCalledWith('cus_1', { email: '393480000000@phone.rerun.build' })
    })

    it('leaves the email of a customer that has one', async () => {
        useDb({ row: FRESH_WORKSPACE })
        await createPlanCheckoutSession(BASE_SELECTION)
        expect(stripe.customers.update).not.toHaveBeenCalled()
    })

    it('sells the selection in the app-rendered mode, billed today once the trial is spent', async () => {
        useDb({ row: { stripe_customer_id: 'cus_1', trial_ends_at: '2026-01-01', subscription_status: 'canceled' } })
        await expect(createPlanCheckoutSession({ quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })).resolves.toEqual({ clientSecret: 'secret_1', sessionId: 'cs_1', trial: false })

        const params = vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]!
        expect(params).toMatchObject({
            mode: 'subscription',
            ui_mode: 'elements',
            billing_address_collection: 'required',
            line_items: [
                { price: 'price_base_yearly', quantity: 1 },
                { price: 'price_whatsapp_slot_yearly', quantity: 1 },
            ],
        })
        expect(params).not.toHaveProperty('custom_text')
        expect(params.subscription_data).not.toHaveProperty('trial_period_days')
    })

    it('sells the base plan monthly on a card trial, whatever was asked', async () => {
        useDb({ row: { stripe_customer_id: 'cus_1', trial_ends_at: null, subscription_status: null } })
        await expect(createPlanCheckoutSession({ quantities: { linkedin_slot: 0, whatsapp_slot: 2, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })).resolves.toMatchObject({ trial: true })

        const params = vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]!
        expect(params.line_items).toEqual([{ price: 'price_base', quantity: 1 }])
        expect(params.metadata).toMatchObject({ card_trial: '1', workspace_id: '7' })
        expect(params.subscription_data).toMatchObject({ trial_period_days: TRIAL_DAYS })
        expect(params.payment_method_types).toEqual(['card', 'link'])
    })

    it('refuses a trial while every machine is taken', async () => {
        useDb({ row: FRESH_WORKSPACE })
        m.resolveEngineWaitlist.mockResolvedValue(true)
        await expect(createPlanCheckoutSession(BASE_SELECTION)).rejects.toThrow(/Every machine is taken/)
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })

    it('refuses a second plan subscription found on the customer', async () => {
        useDb({ row: FRESH_WORKSPACE })
        vi.mocked(stripe.subscriptions.list).mockResolvedValue({ data: [sub({ id: 'sub_live', status: 'past_due' })] } as never)
        await expect(createPlanCheckoutSession(BASE_SELECTION)).rejects.toThrow(/already has a subscription/)
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
    })

    it('refuses when the stored subscription is still billed', async () => {
        useDb({ row: { ...FRESH_WORKSPACE, stripe_subscription_id: 'sub_old' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ id: 'sub_old', status: 'unpaid' }) as never)
        await expect(createPlanCheckoutSession(BASE_SELECTION)).rejects.toThrow(/already has a subscription/)
    })

    it('ignores live template subscriptions and dead plan ones on the customer', async () => {
        useDb({ row: { ...FRESH_WORKSPACE, stripe_subscription_id: 'sub_gone' } })
        vi.mocked(stripe.subscriptions.retrieve).mockRejectedValue(new Error('No such subscription'))
        vi.mocked(stripe.subscriptions.list).mockResolvedValue({
            data: [sub({ id: 'sub_tpl', metadata: { kind: 'template_purchase' } }), sub({ id: 'sub_dead', status: 'canceled' })],
        } as never)
        await expect(createPlanCheckoutSession(BASE_SELECTION)).resolves.toMatchObject({ trial: true })
    })

    it('creates the Stripe customer first when the workspace has none', async () => {
        const db = useDb({ row: { ...FRESH_WORKSPACE, stripe_customer_id: null } })
        vi.mocked(stripe.customers.create).mockResolvedValue({ id: 'cus_new' } as never)
        await createPlanCheckoutSession(BASE_SELECTION)
        expect(stripe.customers.create).toHaveBeenCalledWith({ email: 'a@b.co', name: 'Acme', metadata: { workspace_id: String(WORKSPACE_ID) }, preferred_locales: ['en'] })
        expect(db.updates()[0]).toEqual({ stripe_customer_id: 'cus_new' })
        expect(vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]).toMatchObject({ customer: 'cus_new' })
    })

    it('refuses an unknown interval', async () => {
        useDb({ row: { stripe_customer_id: 'cus_1' } })
        await expect(createPlanCheckoutSession({ quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'weekly' as never })).rejects.toThrow('Invalid billing interval.')
    })
})

describe('updatePlanCheckoutSession', () => {
    it('sends the whole list of line items again', async () => {
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue({ status: 'open', mode: 'subscription', metadata: { workspace_id: '7' } } as never)
        await updatePlanCheckoutSession('cs_1', { quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })
        expect(stripe.checkout.sessions.update).toHaveBeenCalledWith('cs_1', { line_items: [{ price: 'price_base', quantity: 1 }, { price: 'price_whatsapp_slot', quantity: 1 }] })
    })

    it('prices a switch of interval on the yearly prices', async () => {
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue({ status: 'open', mode: 'subscription', metadata: { workspace_id: '7' } } as never)
        await updatePlanCheckoutSession('cs_1', { quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'yearly' })
        expect(stripe.checkout.sessions.update).toHaveBeenCalledWith('cs_1', { line_items: [{ price: 'price_base_yearly', quantity: 1 }] })
    })

    it('refuses the session of another workspace, a closed one and a card trial', async () => {
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValueOnce({ status: 'open', mode: 'subscription', metadata: { workspace_id: '8' } } as never)
        await expect(updatePlanCheckoutSession('cs_1', { quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow(/another workspace/)
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValueOnce({ status: 'complete', mode: 'subscription', metadata: { workspace_id: '7' } } as never)
        await expect(updatePlanCheckoutSession('cs_1', { quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow(/closed/)
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValueOnce({ status: 'open', mode: 'subscription', metadata: { workspace_id: '7', card_trial: '1' } } as never)
        await expect(updatePlanCheckoutSession('cs_1', { quantities: { linkedin_slot: 0, whatsapp_slot: 0, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' })).rejects.toThrow(/trial plan/)
        expect(stripe.checkout.sessions.update).not.toHaveBeenCalled()
    })

    it('records the terms acceptance on the session', async () => {
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValue({ status: 'open', mode: 'subscription', metadata: { workspace_id: '7' } } as never)
        await acceptPlanTerms('cs_1')
        expect(stripe.checkout.sessions.update).toHaveBeenCalledWith('cs_1', { metadata: { terms_accepted_at: expect.any(String) } })
    })
})

describe('createPlanCardSetupSession', () => {
    it('opens the card form of a past-due plan, but sells no plan on it', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'past_due' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'past_due' }) as never)
        vi.mocked(stripe.checkout.sessions.create).mockResolvedValue({ id: 'cs_s', client_secret: 'secret_s' } as never)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ email: 'a@b.co' } as never)

        await expect(createPlanCardSetupSession()).resolves.toEqual({ clientSecret: 'secret_s', sessionId: 'cs_s' })
        expect(vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]).toMatchObject({ mode: 'setup', ui_mode: 'elements', metadata: { kind: 'plan_card_setup', subscription_id: 'sub_1' } })
        expect(vi.mocked(stripe.checkout.sessions.create).mock.calls[0][0]!.payment_method_types).toEqual(['card', 'link'])
    })
})

describe('createPlanCardSetupSession for a phone account', () => {
    it('lends its placeholder to a customer without an email', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing' } })
        m.getServerSession.mockResolvedValue({ session: { email: '393480000000@phone.rerun.build' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing' }) as never)
        vi.mocked(stripe.checkout.sessions.create).mockResolvedValue({ id: 'cs_s', client_secret: 'secret_s' } as never)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ email: null } as never)

        await createPlanCardSetupSession()
        expect(stripe.customers.update).toHaveBeenCalledWith('cus_1', { email: '393480000000@phone.rerun.build' })
    })
})

describe('syncStripeCustomerEmail', () => {
    function useCustomer(email: string | null) {
        const fake = fakeSupabase(table => {
            if (table === 'workspace_members') return { data: [{ workspace_id: WORKSPACE_ID }] }
            if (table === 'workspaces') return { data: [{ stripe_customer_id: 'cus_1' }] }
            return undefined
        })
        m.createServiceRoleClient.mockReturnValue(fake.client)
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ email } as never)
    }

    it('replaces the placeholder of a phone account with the address it confirms', async () => {
        useCustomer('393480000000@phone.rerun.build')
        await syncStripeCustomerEmail('user-1', 'ada@rerun.build')
        expect(stripe.customers.update).toHaveBeenCalledWith('cus_1', { email: 'ada@rerun.build' })
    })

    it('leaves a real address alone', async () => {
        useCustomer('teammate@rerun.build')
        await syncStripeCustomerEmail('user-1', 'ada@rerun.build')
        expect(stripe.customers.update).not.toHaveBeenCalled()
    })
})

describe('completeCardSetupSession', () => {
    it('pays the invoice a failed payment left open with the new card, not the declined one', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'past_due' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'past_due', default_payment_method: 'pm_declined' }) as never)
        vi.mocked(stripe.setupIntents.retrieve).mockResolvedValue({ payment_method: 'pm_new' } as never)
        vi.mocked(stripe.invoices.list).mockResolvedValue({ data: [{ id: 'in_open' }] } as never)

        await completeCardSetupSession({ metadata: { subscription_id: 'sub_1' }, setup_intent: 'seti_1' } as never)
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', { default_payment_method: 'pm_new' })
        expect(stripe.customers.update).toHaveBeenCalledWith('cus_1', { invoice_settings: { default_payment_method: 'pm_new' } })
        expect(stripe.invoices.pay).toHaveBeenCalledWith('in_open', { payment_method: 'pm_new' })
    })

    it('leaves a trial to the dialog, which runs the plan change once the card is saved', async () => {
        useDb({ row: { stripe_subscription_id: 'sub_1', subscription_status: 'trialing' } })
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing', default_payment_method: 'pm_new' }) as never)

        await completeCardSetupSession({ metadata: { subscription_id: 'sub_1' } } as never)
        expect(stripe.invoices.pay).not.toHaveBeenCalled()
        expect(vi.mocked(stripe.subscriptions.update).mock.calls.map(([, params]) => Object.keys(params ?? {}))).not.toContainEqual(expect.arrayContaining(['items']))
    })
})

describe('checkoutPaymentMethodId', () => {
    it('falls back on the subscription card without a session', async () => {
        expect(await checkoutPaymentMethodId(undefined, sub({ default_payment_method: 'pm_sub' }))).toBe('pm_sub')
        expect(stripe.setupIntents.retrieve).not.toHaveBeenCalled()
    })

    it('falls back on the subscription card when the setup intent carries none', async () => {
        vi.mocked(stripe.setupIntents.retrieve).mockResolvedValue({ payment_method: null } as never)
        expect(await checkoutPaymentMethodId({ setup_intent: 'seti_1' } as never, sub({ default_payment_method: 'pm_sub' }))).toBe('pm_sub')
    })
})
