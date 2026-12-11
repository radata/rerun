import { whiteLabelMonthlyCents } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CLIENT, NORDLYS, organizationContext, organizationRow, organizationWorld, workspaceRow, type OrganizationWorld } from '@/ee/test/organization-world'

vi.mock('@/ee/lib/billing/stripe', async importOriginal => ({ ...(await importOriginal<typeof import('@/ee/lib/billing/stripe')>()), stripe: (await import('@/ee/test/stripe-fake')).fakeStripe() }))

const { stripe } = await import('@/ee/lib/billing/stripe')
const { loadOrganizationBilling } = await import('./organization-billing.service')
const { loadWorkspaceProApps, saveWorkspaceProApps } = await import('./organization-pro-apps.service')
const { resyncOrganizationItems } = await import('./organization-items.service')

const OTHER = 21
const REQUEST = '00000000-0000-4000-8000-0000000f0001'

let world: OrganizationWorld

function subscription(items: { id: string; price: string; quantity: number }[], fields: Record<string, unknown> = {}) {
    return { id: 'sub_org', status: 'active', pending_update: null, items: { data: items.map(item => ({ id: item.id, price: { id: item.price }, quantity: item.quantity, metadata: {} })) }, ...fields }
}

const SEATS = { id: 'si_seats', price: 'price_white_label', quantity: 3 }

function onStripe(fields: Record<string, unknown> = {}) {
    world.rows('organizations').splice(0, 1, organizationRow({ billing: 'stripe', stripe_subscription_id: 'sub_org', stripe_customer_id: 'cus_org', subscription_status: 'active' }))
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription([SEATS], fields) as never)
}

function given(workspaceId: number, slug: string, slots: number) {
    world.rows('workspace_apps').push({ workspace_id: workspaceId, app_slug: slug, slots, status: 'active' })
}

function connected(workspaceId: number, slug: string, count: number) {
    for (let i = 0; i < count; i++) world.rows('app_connections').push({ id: `${slug}-${workspaceId}-${i}`, workspace_id: workspaceId, app_slug: slug, status: 'connected' })
}

const ctx = () => organizationContext(world)
const slotsOf = (workspaceId: number) => Object.fromEntries(world.rows('workspace_apps').filter(row => row.workspace_id === workspaceId).map(row => [row.app_slug, row.slots]))

beforeEach(() => {
    vi.clearAllMocks()
    process.env.STRIPE_PRICE_WHITE_LABEL_MONTHLY = 'price_white_label'
    world = organizationWorld({ workspaces: [workspaceRow(CLIENT), workspaceRow(OTHER)], workspace_apps: [], app_connections: [] })
})

describe('the accounts an organization gives a workspace', () => {
    it('reads what it gave, what is connected, and the price of one place of each app', async () => {
        given(CLIENT, 'whatsapp', 3)
        connected(CLIENT, 'whatsapp', 2)

        expect(await loadWorkspaceProApps(ctx(), CLIENT)).toEqual({
            apps: [
                { slug: 'whatsapp', slots: 3, accounts: 2, slotCents: 900 },
                { slug: 'linkedin', slots: 0, accounts: 0, slotCents: 900 },
                { slug: 'slack', slots: 0, accounts: 0, slotCents: 300 },
            ],
            manual: true,
        })
    })

    it('bills the sum over its running workspaces on its subscription, then writes what it gave', async () => {
        onStripe()
        given(OTHER, 'whatsapp', 2)
        given(OTHER, 'linkedin', 1)

        await saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 3, linkedin: 0, slack: 0 }, REQUEST)

        expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith(
            'sub_org',
            {
                items: [
                    { price: 'price_whatsapp_slot', quantity: 5, metadata: { kind: 'organization_pro_app' } },
                    { price: 'price_linkedin_slot', quantity: 1, metadata: { kind: 'organization_pro_app' } },
                ],
                proration_behavior: 'always_invoice',
                payment_behavior: 'error_if_incomplete',
            },
            { idempotencyKey: `pro-apps-${REQUEST}-raise` },
        )
        expect(slotsOf(CLIENT)).toEqual({ whatsapp: 3, linkedin: 0, slack: 0 })
    })

    it('bills the Slack places it gives on a Slack Pro item of their own', async () => {
        onStripe()
        given(OTHER, 'slack', 2)

        await saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 0, linkedin: 0, slack: 1 }, REQUEST)

        expect(vi.mocked(stripe.subscriptions.update).mock.calls[0][1]).toEqual({
            items: [{ price: 'price_slack_slot', quantity: 3, metadata: { kind: 'organization_pro_app' } }],
            proration_behavior: 'always_invoice',
            payment_behavior: 'error_if_incomplete',
        })
        expect(slotsOf(CLIENT)).toEqual({ whatsapp: 0, linkedin: 0, slack: 1 })
    })

    it('never gives fewer Slack places than the coworkers already in the client Slack, waiting to be allowed included', async () => {
        given(CLIENT, 'slack', 2)
        connected(CLIENT, 'slack', 1)
        world.rows('app_connections').push({ id: 'slack-waiting', workspace_id: CLIENT, app_slug: 'slack', status: 'connecting' })

        await expect(saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 0, linkedin: 0, slack: 1 }, REQUEST)).rejects.toMatchObject({ code: 'proAppsBelowAccounts' })
        expect(slotsOf(CLIENT)).toEqual({ slack: 2 })
    })

    it('charges the raise and credits nothing for the cut made with it', async () => {
        onStripe()
        given(CLIENT, 'whatsapp', 1)
        given(CLIENT, 'linkedin', 3)
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(
            subscription([SEATS, { id: 'si_wa', price: 'price_whatsapp_slot', quantity: 1 }, { id: 'si_li', price: 'price_linkedin_slot', quantity: 3 }]) as never,
        )

        await saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 2, linkedin: 0, slack: 0 }, REQUEST)

        expect(vi.mocked(stripe.subscriptions.update).mock.calls.map(call => [call[1], call[2]])).toEqual([
            [{ items: [{ id: 'si_wa', quantity: 2 }], proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' }, { idempotencyKey: `pro-apps-${REQUEST}-raise` }],
            [{ items: [{ id: 'si_li', deleted: true }], proration_behavior: 'none' }, { idempotencyKey: `pro-apps-${REQUEST}-cut` }],
        ])
        expect(slotsOf(CLIENT)).toEqual({ whatsapp: 2, linkedin: 0, slack: 0 })
    })

    it('takes accounts off the next invoice, never charging for a cut', async () => {
        onStripe()
        given(CLIENT, 'whatsapp', 3)
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription([SEATS, { id: 'si_wa', price: 'price_whatsapp_slot', quantity: 3 }]) as never)

        await saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 0, linkedin: 0, slack: 0 }, REQUEST)

        expect(vi.mocked(stripe.subscriptions.update).mock.calls[0][1]).toEqual({ items: [{ id: 'si_wa', deleted: true }], proration_behavior: 'none' })
        expect(slotsOf(CLIENT)).toEqual({ whatsapp: 0, linkedin: 0, slack: 0 })
    })

    it('never gives fewer than the accounts already connected', async () => {
        given(CLIENT, 'whatsapp', 2)
        connected(CLIENT, 'whatsapp', 2)

        await expect(saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 1, linkedin: 0, slack: 0 }, REQUEST)).rejects.toMatchObject({ code: 'proAppsBelowAccounts' })
        expect(slotsOf(CLIENT)).toEqual({ whatsapp: 2 })
    })

    it('leaves the workspace as it was when the card declines', async () => {
        onStripe()
        vi.mocked(stripe.subscriptions.update).mockRejectedValueOnce(Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError' }))

        await expect(saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 1, linkedin: 0, slack: 0 }, REQUEST)).rejects.toMatchObject({ code: 'chargeRefused' })
        expect(slotsOf(CLIENT)).toEqual({})
    })

    it('waits for a payment to settle before another change', async () => {
        onStripe({ status: 'past_due' })

        await expect(saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 1, linkedin: 0, slack: 0 }, REQUEST)).rejects.toMatchObject({ code: 'organizationSubscriptionNotActive' })
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    })

    it('writes nothing to Stripe for an organization billed by hand', async () => {
        await saveWorkspaceProApps(ctx(), CLIENT, { whatsapp: 2, linkedin: 1, slack: 0 }, REQUEST)

        expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled()
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
        expect(slotsOf(CLIENT)).toEqual({ whatsapp: 2, linkedin: 1, slack: 0 })
    })

    it('stops billing the accounts of an archived workspace, from the next invoice', async () => {
        onStripe()
        given(CLIENT, 'whatsapp', 2)
        given(OTHER, 'whatsapp', 1)
        vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription([SEATS, { id: 'si_wa', price: 'price_whatsapp_slot', quantity: 3 }]) as never)
        world.rows('workspaces').find(row => row.id === CLIENT)!.organization_archived_at = '2026-12-09T10:00:00.000Z'

        await resyncOrganizationItems(world.client, NORDLYS)

        expect(vi.mocked(stripe.subscriptions.update).mock.calls[0][1]).toEqual({ items: [{ id: 'si_wa', quantity: 1 }], proration_behavior: 'none' })
    })

    it('adds what it gives to the monthly amount of its Billing page', async () => {
        onStripe()
        given(CLIENT, 'whatsapp', 2)
        given(OTHER, 'linkedin', 1)
        given(OTHER, 'slack', 2)
        world.rows('organizations')[0].max_workspaces = 3

        expect(await loadOrganizationBilling(ctx())).toMatchObject({ mode: 'stripe', monthlyCents: whiteLabelMonthlyCents(3) + 3 * 900 + 2 * 300, proAppsCents: 3 * 900 + 2 * 300 })
    })
})
