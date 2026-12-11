// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { m, PERIOD_END, useDb, sub, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PHONE_REQUIRED_MESSAGE } from '@/lib/phone/verification'
import { stripe } from '@/ee/lib/billing/stripe'
import { trialArm } from '@/ee/lib/billing/trial-experiment'
import { TRIAL_DAYS } from '@rerun/contracts'
import { extendTrial, startCardlessTrial } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('startCardlessTrial', () => {
    const ids = Array.from({ length: 200 }, (_, i) => i + 1)
    const cardlessId = ids.find(id => trialArm(id) === 'cardless')!
    const cardId = ids.find(id => trialArm(id) === 'card')!
    const freshWorkspace = { id: cardlessId, name: 'Acme', trial_ends_at: null, subscription_status: null, stripe_customer_id: 'cus_1', stripe_subscription_id: null, current_period_end: null, rerun_budget_micros: 0 }

    beforeEach(() => {
        m.requireWorkspaceId.mockResolvedValue(cardlessId)
        vi.mocked(stripe.subscriptions.list).mockResolvedValue({ data: [] } as never)
        vi.mocked(stripe.subscriptions.create).mockResolvedValue(sub({ status: 'trialing', trial_end: PERIOD_END, metadata: { workspace_id: String(cardlessId), plan: 'base' } }) as never)
    })

    it('refuses an anonymous session without reading the workspace', async () => {
        m.getServerSession.mockResolvedValue({ session: { email: null, is_anonymous: true } })
        await expect(startCardlessTrial()).resolves.toBe(false)
        expect(m.requireWorkspaceId).not.toHaveBeenCalled()
    })

    it('answers true without a second subscription when the workspace is already entitled', async () => {
        useDb({ row: { ...freshWorkspace, subscription_status: 'past_due' } })
        await expect(startCardlessTrial()).resolves.toBe(true)
        expect(stripe.subscriptions.create).not.toHaveBeenCalled()
    })

    it('refuses a workspace whose trial is spent', async () => {
        useDb({ row: { ...freshWorkspace, trial_ends_at: '2026-09-01T00:00:00Z', subscription_status: 'canceled' } })
        await expect(startCardlessTrial()).resolves.toBe(false)
        expect(stripe.subscriptions.create).not.toHaveBeenCalled()
    })

    it('sends the card arm of the experiment to the card checkout', async () => {
        m.requireWorkspaceId.mockResolvedValue(cardId)
        useDb({ row: { ...freshWorkspace, id: cardId } })
        await expect(startCardlessTrial()).resolves.toBe(false)
        expect(stripe.subscriptions.create).not.toHaveBeenCalled()
    })

    it('starts the card arm without a card from the app, which sells nothing', async () => {
        m.requireWorkspaceId.mockResolvedValue(cardId)
        useDb({ row: { ...freshWorkspace, id: cardId } })
        await expect(startCardlessTrial('ios')).resolves.toBe(true)
        expect(stripe.subscriptions.create).toHaveBeenCalledWith(expect.objectContaining({ trial_settings: { end_behavior: { missing_payment_method: 'cancel' } }, metadata: expect.objectContaining({ workspace_id: String(cardId), origin: 'ios' }) }), { idempotencyKey: `cardless-trial-ws-${cardId}` })
    })

    it('still refuses a spent trial from the app', async () => {
        useDb({ row: { ...freshWorkspace, trial_ends_at: '2026-09-01T00:00:00Z', subscription_status: 'canceled' } })
        await expect(startCardlessTrial('ios')).resolves.toBe(false)
        expect(stripe.subscriptions.create).not.toHaveBeenCalled()
    })

    it('waits for a pending phone step', async () => {
        useDb({ row: freshWorkspace })
        m.isPhoneStepPending.mockResolvedValueOnce(true)
        await expect(startCardlessTrial()).rejects.toThrow(PHONE_REQUIRED_MESSAGE)
        expect(stripe.subscriptions.create).not.toHaveBeenCalled()
    })

    it('refuses a trial while every machine is taken', async () => {
        useDb({ row: freshWorkspace })
        m.resolveEngineWaitlist.mockResolvedValue(true)
        await expect(startCardlessTrial()).rejects.toThrow(/Every machine is taken/)
        expect(stripe.subscriptions.create).not.toHaveBeenCalled()
    })

    it('refuses a second plan subscription found on the customer', async () => {
        useDb({ row: freshWorkspace })
        vi.mocked(stripe.subscriptions.list).mockResolvedValue({ data: [sub({ id: 'sub_live', status: 'past_due' })] } as never)
        await expect(startCardlessTrial()).rejects.toThrow(/already has a subscription/)
        expect(stripe.subscriptions.create).not.toHaveBeenCalled()
    })

    it('creates a usd trial that cancels without a card, idempotent per workspace', async () => {
        const db = useDb({ row: freshWorkspace })
        m.affiliateReferralMetadata.mockResolvedValue({ affonso_referral: 'ref_1' })

        await expect(startCardlessTrial()).resolves.toBe(true)

        expect(stripe.subscriptions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                customer: 'cus_1',
                items: [{ price: 'price_base', quantity: 1 }],
                currency: 'usd',
                trial_period_days: TRIAL_DAYS,
                trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
                automatic_tax: { enabled: false },
                metadata: { workspace_id: String(cardlessId), plan: 'base', origin: 'web', affonso_referral: 'ref_1' },
            }),
            { idempotencyKey: `cardless-trial-ws-${cardlessId}` },
        )
        expect(db.updates()).toContainEqual(expect.objectContaining({ subscription_status: 'trialing', stripe_subscription_id: 'sub_1' }))
    })
})

describe('extendTrial', () => {
    it('pushes the trial end back by whole days, idempotently', async () => {
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing', trial_end: 1_000_000 }) as never)
        await expect(extendTrial('sub_1', 2, 'extend-1')).resolves.toBe(true)
        expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_1', { trial_end: 1_000_000 + 2 * 86_400, proration_behavior: 'none' }, { idempotencyKey: 'extend-1' })
    })

    it('has nothing to extend outside a trial', async () => {
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'active', trial_end: 1_000_000 }) as never)
        await expect(extendTrial('sub_1', 2, 'extend-1')).resolves.toBe(false)
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(sub({ status: 'trialing', trial_end: null }) as never)
        await expect(extendTrial('sub_1', 2, 'extend-1')).resolves.toBe(false)
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    })
})
