import type { MachineReading } from '@rerun/contracts'
import { whiteLabelMonthlyCents } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CLIENT, NORDLYS, organizationContext, organizationRow, organizationWorld, workspaceRow, type OrganizationWorld } from '@/ee/test/organization-world'
import { withServiceRole } from '@/test/service-role'

const m = vi.hoisted(() => ({
    readMachine: vi.fn<(workspaceId: number) => Promise<MachineReading | null>>(async () => null),
    applyMachineSize: vi.fn<(workspaceId: number) => Promise<void>>(async () => {}),
}))
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@rerun/cloud/engines', async importOriginal => ({ ...(await importOriginal<object>()), readMachine: m.readMachine, applyMachineSize: m.applyMachineSize }))
vi.mock('@/ee/lib/billing/stripe', async importOriginal => ({ ...(await importOriginal<typeof import('@/ee/lib/billing/stripe')>()), stripe: (await import('@/ee/test/stripe-fake')).fakeStripe() }))

const { stripe } = await import('@/ee/lib/billing/stripe')
const { seatItemOf } = await import('@/ee/lib/billing/white-label')
const { loadOrganizationBilling } = await import('./organization-billing.service')
const { resyncOrganizationItems } = await import('./organization-items.service')
const { resizeOrganizationWorkspace } = await import('./organization-machines.service')

const OTHER = 21
const REQUEST = '00000000-0000-4000-8000-0000000f0002'

let world: OrganizationWorld

type Item = { id: string; price: string; quantity: number; kind?: string }

function subscription(items: Item[], fields: Record<string, unknown> = {}) {
    return { id: 'sub_org', status: 'active', pending_update: null, items: { data: items.map(item => ({ id: item.id, price: { id: item.price }, quantity: item.quantity, metadata: item.kind ? { kind: item.kind } : {} })) }, ...fields }
}

const SEATS: Item = { id: 'si_seats', price: 'price_white_label', quantity: 3 }

function onStripe(items: Item[] = [SEATS], fields: Record<string, unknown> = {}) {
    world.rows('organizations').splice(0, 1, organizationRow({ billing: 'stripe', stripe_subscription_id: 'sub_org', stripe_customer_id: 'cus_org', subscription_status: 'active' }))
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription(items, fields) as never)
}

const ctx = () => organizationContext(world)
const sizeOf = (workspaceId: number) => world.rows('workspaces').find(row => row.id === workspaceId)?.machine_size
const running = (size: MachineReading['size'], diskGib: number, usedDiskGib: number): MachineReading => ({ size, diskGib, usedDiskGib })

beforeEach(() => {
    vi.clearAllMocks()
    process.env.STRIPE_PRICE_WHITE_LABEL_MONTHLY = 'price_white_label'
    world = withServiceRole(organizationWorld({ workspaces: [workspaceRow(CLIENT), workspaceRow(OTHER, { machine_size: 'medium' })], workspace_apps: [] }))
})

describe('the size of a client machine', () => {
    it('charges a larger size at once, then writes it and resizes the machine', async () => {
        onStripe([SEATS, { id: 'si_medium', price: 'price_machine_medium', quantity: 1, kind: 'organization_machine' }])

        await resizeOrganizationWorkspace(ctx(), CLIENT, 'medium', REQUEST)

        expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith(
            'sub_org',
            { items: [{ id: 'si_medium', quantity: 2 }], proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' },
            { idempotencyKey: `machine-${REQUEST}-raise` },
        )
        expect(sizeOf(CLIENT)).toBe('medium')
        expect(m.applyMachineSize).toHaveBeenCalledExactlyOnceWith(CLIENT)
    })

    it('adds the item of a size the organization did not pay for yet', async () => {
        onStripe()

        await resizeOrganizationWorkspace(ctx(), CLIENT, 'large', REQUEST)

        expect(vi.mocked(stripe.subscriptions.update).mock.calls[0][1]).toMatchObject({
            items: [
                { price: 'price_machine_medium', quantity: 1, metadata: { kind: 'organization_machine' } },
                { price: 'price_machine_large', quantity: 1, metadata: { kind: 'organization_machine' } },
            ],
            proration_behavior: 'always_invoice',
        })
    })

    it('makes a smaller size cheaper from the next invoice, without a credit', async () => {
        onStripe([SEATS, { id: 'si_medium', price: 'price_machine_medium', quantity: 1, kind: 'organization_machine' }])
        m.readMachine.mockResolvedValue(running('medium', 60, 9))

        await resizeOrganizationWorkspace(ctx(), OTHER, 'small', REQUEST)

        expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_org', { items: [{ id: 'si_medium', deleted: true }], proration_behavior: 'none' }, { idempotencyKey: `machine-${REQUEST}-set` })
        expect(sizeOf(OTHER)).toBe('small')
        expect(m.applyMachineSize).toHaveBeenCalledExactlyOnceWith(OTHER)
    })

    it('refuses a size too small for what the machine holds, before any charge', async () => {
        onStripe()
        m.readMachine.mockResolvedValue(running('medium', 60, 41))

        await expect(resizeOrganizationWorkspace(ctx(), OTHER, 'small', REQUEST)).rejects.toMatchObject({ code: 'machineDataTooBig', params: { used: 41, size: 20 } })
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
        expect(sizeOf(OTHER)).toBe('medium')
    })

    it('leaves the machine as it was when the card declines', async () => {
        onStripe()
        vi.mocked(stripe.subscriptions.update).mockRejectedValueOnce(Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError' }))

        await expect(resizeOrganizationWorkspace(ctx(), CLIENT, 'medium', REQUEST)).rejects.toMatchObject({ code: 'chargeRefused' })
        expect(sizeOf(CLIENT)).toBe('small')
        expect(m.applyMachineSize).not.toHaveBeenCalled()
    })

    it('waits for a payment to settle before another change', async () => {
        onStripe([SEATS], { status: 'past_due' })

        await expect(resizeOrganizationWorkspace(ctx(), CLIENT, 'medium', REQUEST)).rejects.toMatchObject({ code: 'organizationSubscriptionNotActive' })
        expect(sizeOf(CLIENT)).toBe('small')
    })

    it('refuses an archived workspace', async () => {
        world.rows('workspaces').find(row => row.id === CLIENT)!.organization_archived_at = '2026-12-09T10:00:00.000Z'

        await expect(resizeOrganizationWorkspace(ctx(), CLIENT, 'medium', REQUEST)).rejects.toMatchObject({ code: 'workspaceArchived' })
    })

    it('bills nothing for the size it already has, and asks the machine to reach it again', async () => {
        onStripe()

        await resizeOrganizationWorkspace(ctx(), OTHER, 'medium', REQUEST)

        expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled()
        expect(stripe.subscriptions.update).not.toHaveBeenCalled()
        expect(m.applyMachineSize).toHaveBeenCalledExactlyOnceWith(OTHER)
    })

    it('charges only the difference from a Medium to a Large, the Medium paying toward it', async () => {
        onStripe([SEATS, { id: 'si_medium', price: 'price_machine_medium', quantity: 1, kind: 'organization_machine' }])

        await resizeOrganizationWorkspace(ctx(), OTHER, 'large', REQUEST)

        expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith(
            'sub_org',
            {
                items: [
                    { id: 'si_medium', deleted: true },
                    { price: 'price_machine_large', quantity: 1, metadata: { kind: 'organization_machine' } },
                ],
                proration_behavior: 'always_invoice',
                payment_behavior: 'error_if_incomplete',
            },
            { idempotencyKey: `machine-${REQUEST}-raise` },
        )
        expect(sizeOf(OTHER)).toBe('large')
    })

    it('charges nothing from a Large to a Medium, cheaper from the next invoice', async () => {
        world.rows('workspaces').find(row => row.id === OTHER)!.machine_size = 'large'
        onStripe([SEATS, { id: 'si_large', price: 'price_machine_large', quantity: 1, kind: 'organization_machine' }])
        m.readMachine.mockResolvedValue(running('large', 150, 30))

        await resizeOrganizationWorkspace(ctx(), OTHER, 'medium', REQUEST)

        expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith(
            'sub_org',
            {
                items: [
                    { id: 'si_large', deleted: true },
                    { price: 'price_machine_medium', quantity: 1, metadata: { kind: 'organization_machine' } },
                ],
                proration_behavior: 'none',
            },
            { idempotencyKey: `machine-${REQUEST}-set` },
        )
        expect(sizeOf(OTHER)).toBe('medium')
    })

    it('writes nothing to Stripe for an organization billed by hand', async () => {
        await resizeOrganizationWorkspace(ctx(), CLIENT, 'large', REQUEST)

        expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled()
        expect(sizeOf(CLIENT)).toBe('large')
        expect(m.applyMachineSize).toHaveBeenCalledExactlyOnceWith(CLIENT)
    })
})

describe('what the organization pays for its machines', () => {
    it('stops billing the machine of an archived workspace, from the next invoice', async () => {
        onStripe([SEATS, { id: 'si_medium', price: 'price_machine_medium', quantity: 1, kind: 'organization_machine' }])
        world.rows('workspaces').find(row => row.id === OTHER)!.organization_archived_at = '2026-12-09T10:00:00.000Z'

        await resyncOrganizationItems(world.client, NORDLYS)

        expect(vi.mocked(stripe.subscriptions.update).mock.calls[0][1]).toEqual({ items: [{ id: 'si_medium', deleted: true }], proration_behavior: 'none' })
    })

    it('adds its larger machines to the monthly amount of its Billing page', async () => {
        onStripe()

        expect(await loadOrganizationBilling(ctx())).toMatchObject({ mode: 'stripe', machinesCents: 2_000, monthlyCents: whiteLabelMonthlyCents(3) + 2_000 })
    })

    it('never counts a machine item as the workspaces it pays for', () => {
        delete process.env.STRIPE_PRICE_WHITE_LABEL_MONTHLY
        const items = subscription([{ id: 'si_medium', price: 'price_machine_medium', quantity: 4, kind: 'organization_machine' }, { id: 'si_seats', price: 'price_manual', quantity: 7 }])

        expect(seatItemOf(items as never)?.id).toBe('si_seats')
    })
})
