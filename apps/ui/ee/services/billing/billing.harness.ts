import type Stripe from 'stripe'
import { vi } from 'vitest'
import { stripe } from '@/ee/lib/billing/stripe'
import { fakeSupabase, writeMethodOf } from '@/test/supabase-fake'

// What every test of the billing services stands on: a fake Stripe, the mocked collaborators and a fake
// Supabase. Imported before @/ee/services/billing, so its mocks apply to it.

const m = vi.hoisted(() => ({
    createServiceRoleClient: vi.fn(),
    requireWorkspaceId: vi.fn(),
    getServerSession: vi.fn(),
    getAppOrigin: vi.fn(),
    affiliateReferralMetadata: vi.fn(),
    reconcileAgentActivation: vi.fn(),
    wakePlanLimitedAgents: vi.fn(),
    requestAgentActivationSync: vi.fn(),
    sendTrialStartedReceipt: vi.fn(),
    sendPaymentFailedNotice: vi.fn(),
    reportSubscriptionCancelled: vi.fn(),
    reportSubscriptionTransition: vi.fn(),
    reportTrialConverted: vi.fn(),
    reportTrialPaymentFailed: vi.fn(),
    requestBoxRestore: vi.fn(),
    readMachine: vi.fn(),
    applyMachineSize: vi.fn(),
    resolveEngineWaitlist: vi.fn(),
    isPhoneStepPending: vi.fn(),
}))
export { m }

vi.mock('@/ee/lib/billing/stripe', async importOriginal => ({
    ...(await importOriginal<typeof import('@/ee/lib/billing/stripe')>()),
    stripe: (await import('@/ee/test/stripe-fake')).fakeStripe(),
    subscriptionOfInvoice: vi.fn(),
}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: m.createServiceRoleClient }))
vi.mock('@/app/api/_auth/ownership', () => ({ requireWorkspaceId: m.requireWorkspaceId }))
vi.mock('@/supabase/session/getServerSession', () => ({ getServerSession: m.getServerSession, getSessionWorkspace: m.getServerSession }))
vi.mock('@/lib/app-origin', () => ({ getAppOrigin: m.getAppOrigin }))
vi.mock('@/ee/lib/billing/affiliate', () => ({ affiliateReferralMetadata: m.affiliateReferralMetadata }))
vi.mock('@/app/api/_services/agent-activation.service', () => ({ reconcileAgentActivation: m.reconcileAgentActivation, wakePlanLimitedAgents: m.wakePlanLimitedAgents }))
vi.mock('@/trigger/sync-agent-activation', () => ({ requestAgentActivationSync: m.requestAgentActivationSync }))
vi.mock('@/ee/lib/lifecycle/trial-receipt', () => ({ sendTrialStartedReceipt: m.sendTrialStartedReceipt }))
vi.mock('@/ee/lib/lifecycle/payment-failed-notice', () => ({ sendPaymentFailedNotice: m.sendPaymentFailedNotice }))
vi.mock('../billing-analytics.service', () => ({
    reportSubscriptionCancelled: m.reportSubscriptionCancelled,
    reportSubscriptionTransition: m.reportSubscriptionTransition,
    reportTrialConverted: m.reportTrialConverted,
    reportTrialPaymentFailed: m.reportTrialPaymentFailed,
}))
vi.mock('@rerun/cloud/engines', () => ({ requestBoxRestore: m.requestBoxRestore, readMachine: m.readMachine, applyMachineSize: m.applyMachineSize }))
vi.mock('@/app/api/_services/waitlist.service', () => ({ resolveEngineWaitlist: m.resolveEngineWaitlist }))
vi.mock('@/app/api/_services/phone-gate.service', () => ({ isPhoneStepPending: m.isPhoneStepPending }))
vi.mock('@/ee/lib/billing/trial-experiment', async importOriginal => {
    const actual = await importOriginal<typeof import('@/ee/lib/billing/trial-experiment')>()
    return { ...actual, trialArm: (id: number, share = 0.5) => actual.trialArm(id, share) }
})

export const WORKSPACE_ID = 7
export const PERIOD_END = 1_900_000_000
export const iso = (seconds: number) => new Date(seconds * 1000).toISOString()

type Row = Record<string, unknown> | null

// Every read of `workspaces` answers the same row: each function only picks the columns it asked for.
export function useDb({ row = null, updateError = null, readError = null, members = 1, invites = 0 }: { row?: Row; updateError?: unknown; readError?: unknown; members?: number; invites?: number } = {}) {
    const fake = fakeSupabase((table, calls) => {
        if (table === 'workspaces') return writeMethodOf(calls) ? { error: updateError } : readError ? { data: null, error: readError } : { data: row }
        if (table === 'workspace_members') return { count: members }
        if (table === 'workspace_invitations') return { count: invites }
        return undefined
    })
    m.createServiceRoleClient.mockReturnValue(fake.client)
    return { ...fake, updates: () => fake.writes('workspaces').map(write => write.payload as Record<string, unknown>) }
}

export type ItemSpec = { price: string; quantity?: number; id?: string; end?: number }

export function sub(fields: Record<string, unknown> & { items?: ItemSpec[] } = {}): Stripe.Subscription {
    const { items = [{ price: 'price_base', quantity: 1 }], ...rest } = fields
    return {
        id: 'sub_1',
        object: 'subscription',
        status: 'active',
        customer: 'cus_1',
        metadata: { workspace_id: String(WORKSPACE_ID), plan: 'base' },
        trial_end: null,
        cancel_at: null,
        cancel_at_period_end: false,
        default_payment_method: null,
        automatic_tax: { enabled: true },
        discounts: [],
        items: { data: items.map(({ price, quantity, id, end = PERIOD_END }) => ({ id: id ?? `si_${price}`, quantity, current_period_end: end, price: { id: price, currency: 'usd', unit_amount: 2900 } })) },
        ...rest,
    } as unknown as Stripe.Subscription
}

export function resetBillingMocks() {
    vi.resetAllMocks()
    m.requireWorkspaceId.mockResolvedValue(WORKSPACE_ID)
    m.getServerSession.mockResolvedValue({ session: { email: 'a@b.co' } })
    m.getAppOrigin.mockResolvedValue('https://app.test')
    m.affiliateReferralMetadata.mockResolvedValue({})
    m.resolveEngineWaitlist.mockResolvedValue(false)
    m.wakePlanLimitedAgents.mockResolvedValue({ woken: [], active: [] })
    m.readMachine.mockResolvedValue(null)
    vi.mocked(stripe.subscriptions.update).mockResolvedValue({ pending_update: null } as never)
    vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue({ status: 'requires_action' } as never)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
}
