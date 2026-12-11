// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { m, WORKSPACE_ID, PERIOD_END, iso, useDb, sub, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it } from 'vitest'
import { MICROS_PER_USD } from '@/ee/lib/billing/plans'
import { TRIAL_ACTIVE_AGENTS, TRIAL_DAYS } from '@rerun/contracts'
import { applySubscriptionToWorkspace, markSubscriptionCanceled, markSubscriptionPastDue } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('applySubscriptionToWorkspace', () => {
    it('writes nothing for a template subscription', async () => {
        const db = useDb({ row: { current_period_end: null } })
        await applySubscriptionToWorkspace(sub({ metadata: { kind: 'template_purchase', workspace_id: '7' } }))
        expect(db.calls).toEqual([])
    })

    it('writes nothing for a subscription without the base plan item', async () => {
        const db = useDb({ row: { current_period_end: null } })
        await applySubscriptionToWorkspace(sub({ items: [{ price: 'price_agent_pack', quantity: 2 }] }))
        expect(db.updates()).toEqual([])
    })

    it('does nothing when no workspace matches the metadata or the customer', async () => {
        const db = useDb({ row: null })
        await applySubscriptionToWorkspace(sub({ metadata: {}, customer: 'cus_unknown' }))
        expect(db.chainsOn('workspaces')[0]).toContainEqual({ table: 'workspaces', method: 'eq', args: ['stripe_customer_id', 'cus_unknown'] })
        expect(db.updates()).toEqual([])
        expect(m.reportSubscriptionTransition).not.toHaveBeenCalled()
    })

    it('finds the workspace by its Stripe customer when the metadata is empty', async () => {
        const db = useDb({ row: { id: 12, current_period_end: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ metadata: {} }))
        expect(db.writes('workspaces')[0].filters).toEqual([{ table: 'workspaces', method: 'eq', args: ['id', 12] }])
    })

    it('leaves a lifecycle event alone while the workspace is billed on another live subscription', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_other', subscription_status: 'active', current_period_end: null } })
        await applySubscriptionToWorkspace(sub(), { adopt: false })
        expect(db.updates()).toEqual([])
    })

    it('lets a lifecycle event take over once the stored subscription is canceled', async () => {
        const db = useDb({ row: { stripe_subscription_id: 'sub_other', subscription_status: 'canceled', current_period_end: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub(), { adopt: false })
        expect(db.updates()).toHaveLength(1)
        expect(db.updates()[0]).toMatchObject({ stripe_subscription_id: 'sub_1' })
    })

    it('holds a credit downgrade until the period advances, and lifts a coworker cap left from the packs', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'active', stripe_subscription_id: 'sub_1', max_agents: 20, max_seats: 10, rerun_budget_micros: 50 * MICROS_PER_USD } })
        await applySubscriptionToWorkspace(sub())
        const [update] = db.updates()
        expect(update).toMatchObject({ max_agents: null, max_seats: null, rerun_budget_micros: 50 * MICROS_PER_USD })
        expect(update).not.toHaveProperty('rerun_used_micros')
    })

    it('keeps an unlimited agent count unlimited mid-period', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'active', max_agents: null, max_seats: 3, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub())
        expect(db.updates()[0].max_agents).toBeNull()
    })

    it('keeps the plan credit whatever the add-ons, a legacy agent or credit pack still on the subscription counting for nothing', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'active', max_agents: 5, max_seats: 3, rerun_budget_micros: 5 * MICROS_PER_USD } })
        await applySubscriptionToWorkspace(sub({ items: [{ price: 'price_base', quantity: 1 }, { price: 'price_agent_pack', quantity: 1 }, { price: 'price_credit_pack', quantity: 2 }, { price: 'price_whatsapp_slot', quantity: 3 }] }))
        expect(db.updates()[0]).toMatchObject({ max_agents: null, max_seats: null, rerun_budget_micros: 5 * MICROS_PER_USD })
    })

    it('reads a subscription still holding a legacy agent pack as the plan, never as a template purchase', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'active', max_agents: 15, max_seats: null, rerun_budget_micros: 5 * MICROS_PER_USD } })
        await applySubscriptionToWorkspace(sub({ items: [{ price: 'price_base_49', quantity: 1 }, { price: 'price_agent_pack', quantity: 2 }] }))
        expect(db.updates()[0]).toMatchObject({ stripe_price_id: 'price_base_49', subscription_status: 'active', max_agents: null })
    })

    it('writes the exact derived limits and resets the credit when the period advances', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END - 30 * 86_400), subscription_status: 'active', max_agents: 20, max_seats: 10, rerun_budget_micros: 50 * MICROS_PER_USD } })
        await applySubscriptionToWorkspace(sub())
        expect(db.updates()[0]).toMatchObject({
            stripe_subscription_id: 'sub_1',
            stripe_price_id: 'price_base',
            subscription_status: 'active',
            current_period_end: iso(PERIOD_END),
            plan: 'base',
            max_agents: null,
            max_seats: null,
            model_access: 'best',
            custom_integrations: true,
            rerun_budget_micros: 5 * MICROS_PER_USD,
            rerun_used_micros: 0,
            rerun_period_anchor: expect.any(String),
        })
    })

    it('keeps the existing budget on a trial and sends the trial receipt', async () => {
        const db = useDb({ row: { current_period_end: null, subscription_status: null, max_agents: 5, max_seats: 3, rerun_budget_micros: 0 } })
        const trialEnd = PERIOD_END - 86_400
        await applySubscriptionToWorkspace(sub({ status: 'trialing', trial_start: trialEnd - TRIAL_DAYS * 86_400, trial_end: trialEnd }))
        const [update] = db.updates()
        expect(update.rerun_budget_micros).toBe(0)
        expect(update).not.toHaveProperty('rerun_used_micros')
        expect(update.trial_ends_at).toBe(iso(trialEnd))
        expect(update.trial_started_at).toBe(iso(trialEnd - TRIAL_DAYS * 86_400))
        expect(update.max_seats).toBeNull()
        expect(m.sendTrialStartedReceipt).toHaveBeenCalledWith(db.client, WORKSPACE_ID, iso(trialEnd), TRIAL_DAYS, true)
    })

    it('starts a trial on the trial agent count when the signup wrote no cap', async () => {
        const db = useDb({ row: { current_period_end: null, subscription_status: null, max_agents: null, max_seats: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ status: 'trialing', trial_end: PERIOD_END }))
        expect(db.updates()[0].max_agents).toBe(TRIAL_ACTIVE_AGENTS)
    })

    it('starts a trial on the trial agent count, not the plan one', async () => {
        const db = useDb({ row: { current_period_end: null, subscription_status: null, max_agents: 1, max_seats: 3, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ status: 'trialing', trial_end: PERIOD_END }))
        expect(db.updates()[0].max_agents).toBe(TRIAL_ACTIVE_AGENTS)
    })

    it('keeps a trial raised by hand when the trial is extended', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END - 86_400), subscription_status: 'trialing', max_agents: 5, max_seats: 3, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ status: 'trialing', trial_end: PERIOD_END }))
        expect(db.updates()[0].max_agents).toBe(5)
    })

    it('dates the decline when the subscription turns past_due before the invoice event lands', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'active', payment_failed_at: '2026-09-01T00:00:00.000Z' } })
        await applySubscriptionToWorkspace(sub({ status: 'past_due' }))
        expect(db.updates()[0]).toMatchObject({ subscription_status: 'past_due', payment_failed_at: expect.any(String) })
        expect(db.updates()[0].payment_failed_at).not.toBe('2026-09-01T00:00:00.000Z')
    })

    it('leaves the decline date alone while the subscription stays past_due', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'past_due', payment_failed_at: '2026-11-28T00:00:00.000Z' } })
        await applySubscriptionToWorkspace(sub({ status: 'past_due' }))
        expect(db.updates()[0]).not.toHaveProperty('payment_failed_at')
    })

    it('lifts the trial cap when the trial converts', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END - 86_400), subscription_status: 'trialing', max_agents: TRIAL_ACTIVE_AGENTS, max_seats: 3, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ status: 'active' }))
        expect(db.updates()[0].max_agents).toBeNull()
    })

    it('lifts the trial cap when the trial is ended early, inside the same period', async () => {
        const db = useDb({ row: { current_period_end: iso(PERIOD_END), subscription_status: 'trialing', max_agents: TRIAL_ACTIVE_AGENTS, max_seats: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ status: 'active' }))
        expect(db.updates()[0].max_agents).toBeNull()
    })

    it('grants no budget to a trial on a workspace with no row read back', async () => {
        const db = useDb({ row: null })
        await applySubscriptionToWorkspace(sub({ status: 'trialing', trial_end: PERIOD_END }))
        expect(db.updates()[0].rerun_budget_micros).toBe(0)
    })

    it('never clears trial_ends_at when the subscription carries no trial', async () => {
        const db = useDb({ row: { current_period_end: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ trial_end: null }))
        expect(db.updates()[0]).not.toHaveProperty('trial_ends_at')
        expect(db.updates()[0]).not.toHaveProperty('trial_started_at')
        expect(m.sendTrialStartedReceipt).not.toHaveBeenCalled()
    })

    it('reads the cancellation date off cancel_at first', async () => {
        const db = useDb({ row: { current_period_end: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ cancel_at: PERIOD_END - 100, cancel_at_period_end: true }))
        expect(db.updates()[0].subscription_cancel_at).toBe(iso(PERIOD_END - 100))
    })

    it('falls back on the period end when only cancel_at_period_end is set', async () => {
        const db = useDb({ row: { current_period_end: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ cancel_at_period_end: true }))
        expect(db.updates()[0].subscription_cancel_at).toBe(iso(PERIOD_END))
    })

    it('clears the cancellation date when the cancellation is withdrawn', async () => {
        const db = useDb({ row: { current_period_end: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub())
        expect(db.updates()[0]).toHaveProperty('subscription_cancel_at', null)
    })

    it('restores the Box only for a status that keeps its machine', async () => {
        useDb({ row: { current_period_end: null, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ status: 'active' }))
        expect(m.requestBoxRestore).toHaveBeenCalledWith(WORKSPACE_ID)

        for (const status of ['past_due', 'incomplete'] as const) {
            m.requestBoxRestore.mockClear()
            await applySubscriptionToWorkspace(sub({ status }))
            expect(m.requestBoxRestore).not.toHaveBeenCalled()
        }
    })

    it('reports the transition from the previous status', async () => {
        useDb({ row: { current_period_end: null, subscription_status: 'trialing', rerun_budget_micros: 0 } })
        const subscription = sub()
        await applySubscriptionToWorkspace(subscription)
        expect(m.reportSubscriptionTransition).toHaveBeenCalledWith(subscription, WORKSPACE_ID, 'trialing')
    })

    it('switches back on the coworkers the trial cap had switched off once the trial is paid for', async () => {
        useDb({ row: { current_period_end: null, subscription_status: 'trialing', rerun_budget_micros: 0 } })
        m.wakePlanLimitedAgents.mockResolvedValue({ woken: ['a4'], active: ['a1', 'a2', 'a3'] })
        await applySubscriptionToWorkspace(sub({ status: 'active' }))
        expect(m.wakePlanLimitedAgents).toHaveBeenCalledWith(WORKSPACE_ID)
        expect(m.requestAgentActivationSync).toHaveBeenCalledWith(['a4'], { switchOn: true })
    })

    it('switches them back on when Stripe sends the event again after the workspace write landed', async () => {
        useDb({ row: { current_period_end: null, subscription_status: 'active', rerun_budget_micros: 0 } })
        m.wakePlanLimitedAgents.mockResolvedValue({ woken: ['a4'], active: ['a1', 'a2', 'a3'] })
        await applySubscriptionToWorkspace(sub({ status: 'active' }), { adopt: false, statusBeforeEvent: 'trialing' })
        expect(m.requestAgentActivationSync).toHaveBeenCalledWith(['a4'], { switchOn: true })
    })

    it('reports the transition before the steps that can fail', async () => {
        useDb({ row: { current_period_end: null, subscription_status: 'trialing', rerun_budget_micros: 0 } })
        m.wakePlanLimitedAgents.mockRejectedValue(new Error('agents unreadable'))
        const subscription = sub({ status: 'active' })
        await expect(applySubscriptionToWorkspace(subscription)).rejects.toThrow('agents unreadable')
        expect(m.reportSubscriptionTransition).toHaveBeenCalledWith(subscription, WORKSPACE_ID, 'trialing')
    })

    it.each([
        ['active', 'active'],
        ['trialing', 'trialing'],
        ['trialing', 'past_due'],
        ['canceled', 'active'],
    ] as const)('wakes nothing going from %s to %s', async (before, after) => {
        useDb({ row: { current_period_end: null, subscription_status: before, rerun_budget_micros: 0 } })
        await applySubscriptionToWorkspace(sub({ status: after }))
        expect(m.wakePlanLimitedAgents).not.toHaveBeenCalled()
    })

    it('fails when the workspace write fails, so the webhook answers 500 and Stripe retries', async () => {
        useDb({ row: { current_period_end: null, rerun_budget_micros: 0 }, updateError: { message: 'db down' } })
        await expect(applySubscriptionToWorkspace(sub())).rejects.toMatchObject({ message: 'db down' })
        expect(m.reportSubscriptionTransition).not.toHaveBeenCalled()
    })
})

describe('a workspace an organization runs, with a subscription left over', () => {
    const row = { id: WORKSPACE_ID, plan: 'organization', organization_id: 'org-nordlys', stripe_subscription_id: 'sub_1', subscription_status: 'active', current_period_end: null, first_paid_at: null, max_agents: null, max_seats: null, rerun_budget_micros: 0 }

    it.each([
        ['a purchase', () => applySubscriptionToWorkspace(sub())],
        ['a renewal', () => applySubscriptionToWorkspace(sub(), { adopt: false })],
        ['its end', () => markSubscriptionCanceled(sub())],
        ['a declined charge', () => markSubscriptionPastDue(sub(), { id: 'in_1', attempt_count: 1, amount_due: 2900, currency: 'usd' } as never)],
    ])('is left as it is by %s', async (_event, play) => {
        const db = useDb({ row })
        await play()
        expect(db.updates()).toEqual([])
        expect(m.sendPaymentFailedNotice).not.toHaveBeenCalled()
        expect(m.reportSubscriptionTransition).not.toHaveBeenCalled()
        expect(m.reportSubscriptionCancelled).not.toHaveBeenCalled()
    })
})
