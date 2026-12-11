import { BILLING_ENABLED } from '@rerun/cloud/billing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GET as lifetimeCheckout } from '@/app/(ee)/api/public/lifetime/checkout/route'
import { GET as partnerOfferCheckout } from '@/app/(ee)/api/public/offer/[partner]/checkout/route'
import { AuthorizationError } from '@/app/api/_auth/errors'
import { startAppTrial } from '@/app/api/v1/onboarding/_lib/start-trial'
import { buyCreditAction, changeLifetimeMachineAction, changePlanAction, createPlanCardSetupAction, createPlanCheckoutAction, startTrialAction } from '@/ee/actions/billing.actions'
import { changeOrganizationSeatsAction, renewOrganizationAction, startOrganizationAction } from '@/ee/actions/organization-billing.actions'
import { buyOrganizationCreditAction } from '@/ee/actions/organization.actions'
import { refuseWithoutBilling } from '@/ee/lib/billing/selling'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { getAuthUser, getServerSession, getSessionIdentity } from '@/supabase/session/getServerSession'

const mocks = vi.hoisted(() => ({ stripeTouched: vi.fn() }))

// The self-hosted side of every switch, with or without cloud/ in the checkout.
vi.mock('@rerun/cloud/billing', () => vi.importActual('@/cloud-oss/billing'))
vi.mock('@rerun/cloud/organizations', () => vi.importActual('@/cloud-oss/organizations'))
vi.mock('@/ee/lib/billing/stripe', async importOriginal => ({
    ...(await importOriginal<typeof import('@/ee/lib/billing/stripe')>()),
    stripe: new Proxy(
        {},
        {
            get(_, resource) {
                mocks.stripeTouched(String(resource))
                throw new Error(`stripe.${String(resource)}`)
            },
        },
    ),
}))
vi.mock('@/supabase/session/getServerSession')
vi.mock('@/supabase/serviceRole')

const SELECTION = { quantities: { linkedin_slot: 0, whatsapp_slot: 1, slack_slot: 0, storage_pack: 0 }, interval: 'monthly' } as const
const REQUEST_ID = '00000000-0000-4000-8000-000000000001'

const SALES: [string, () => Promise<unknown>][] = [
    ['a plan through its Checkout', () => createPlanCheckoutAction(SELECTION)],
    ['a plan through the card form', () => createPlanCardSetupAction()],
    ['a plan change', () => changePlanAction(SELECTION)],
    ['a trial', () => startTrialAction()],
    ['a pack of Rerun credit', () => buyCreditAction(1)],
    ['a machine size of a lifetime workspace', () => changeLifetimeMachineAction({ machineSize: 'medium', storagePacks: 0 }, REQUEST_ID)],
    ['an organization', () => startOrganizationAction({ name: 'Nordlys', slug: 'nordlys', workspaces: 3 })],
    ['the renewal of an organization', () => renewOrganizationAction(3)],
    ['more workspaces for an organization', () => changeOrganizationSeatsAction(4)],
    ['credit for an organization', () => buyOrganizationCreditAction({ dollars: 100 })],
]

beforeEach(() => {
    vi.clearAllMocks()
})

describe('a self-hosted install', () => {
    it('runs the self-hosted side of @rerun/cloud/billing', () => {
        expect(BILLING_ENABLED).toBe(false)
        expect(refuseWithoutBilling).toThrow(AuthorizationError)
    })

    it.each(SALES)('refuses %s before it reads the caller or reaches Stripe', async (_sale, sell) => {
        await expect(sell()).resolves.toMatchObject({ ok: false })
        expect(mocks.stripeTouched).not.toHaveBeenCalled()
        for (const read of [getServerSession, getSessionIdentity, getAuthUser, createServiceRoleClient]) expect(read).not.toHaveBeenCalled()
    })

    it('answers the lifetime deal button with a 404', async () => {
        const response = await lifetimeCheckout(new Request('https://app.rerun.test/api/public/lifetime/checkout?from=/lifetime'))
        expect(response.status).toBe(404)
        expect(mocks.stripeTouched).not.toHaveBeenCalled()
    })

    it('answers the partner offer button with a 404', async () => {
        const response = await partnerOfferCheckout(new Request('https://app.rerun.test/api/public/offer/joinsecret/checkout?from=/offer/joinsecret'), { params: Promise.resolve({ partner: 'joinsecret' }) })
        expect(response.status).toBe(404)
        expect(mocks.stripeTouched).not.toHaveBeenCalled()
    })

    it('turns a workspace on from the app without starting a trial on Stripe', async () => {
        const ctx = { workspace: { id: 7, subscription_status: null, organization_id: null } } as never
        expect(await startAppTrial({ req: new Request('https://app.rerun.test', { headers: { 'x-rerun-client': 'ios/200' } }), ctx })).toEqual({ entitled: true })
        expect(mocks.stripeTouched).not.toHaveBeenCalled()
    })
})
