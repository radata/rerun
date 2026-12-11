// @vitest-environment happy-dom
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { mountsConsoleView, button, render, text } from './console-view.harness'
import type { OrganizationBilling } from '@/ee/services/organization-billing.service'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => '/organization', useSearchParams: () => new URLSearchParams() }))

const { BillingView } = await import('./BillingView')

mountsConsoleView()

describe('the console’s Billing', () => {
    const stripe = (overrides: Partial<Extract<OrganizationBilling, { mode: 'stripe' }>> = {}): OrganizationBilling => ({
        mode: 'stripe',
        status: 'active',
        seats: 10,
        activeWorkspaces: 7,
        workspaceCents: 1500,
        proAppsCents: 0,
        machinesCents: 0,
        monthlyCents: 15_000,
        periodEnd: '2027-01-01T00:00:00.000Z',
        cancelAt: null,
        endedAt: null,
        deletionAt: null,
        card: { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 },
        ...overrides,
    })
    const handlers = () => ({ onQuote: vi.fn(), onChangeSeats: vi.fn(), onPortal: vi.fn(async () => ({ ok: true as const })), onKeep: vi.fn(async () => ({ ok: true as const })), onRenew: vi.fn(async () => ({ ok: true as const })) })

    it('shows what it pays, when it renews and the card', async () => {
        await render(<BillingView billing={stripe()} block={null} {...handlers()} />)
        expect(text()).toContain('10 client workspaces')
        expect(text()).toContain('7 running')
        expect(text()).toContain('$150 per month')
        expect(text()).toContain('Renews on')
        expect(text()).toContain('Visa ending in 4242')
        expect(button('Change')!.disabled).toBe(false)
    })

    it('splits the total between its workspaces and the Pro apps accounts it gives', async () => {
        await render(<BillingView billing={stripe({ proAppsCents: 2_700, monthlyCents: 17_700 })} block={null} {...handlers()} />)
        expect(text()).toContain('$177 per month')
        expect(text()).toContain('$15 per workspace and $27 for Pro apps')
    })

    it('adds the larger machines of its workspaces to the split', async () => {
        await render(<BillingView billing={stripe({ machinesCents: 9_000, monthlyCents: 24_000 })} block={null} {...handlers()} />)
        expect(text()).toContain('$15 per workspace and $90 for larger machines')
        await render(<BillingView billing={stripe({ proAppsCents: 900, machinesCents: 2_000, monthlyCents: 17_900 })} block={null} {...handlers()} />)
        expect(text()).toContain('$15 per workspace, $9 for Pro apps and $20 for larger machines')
    })

    it('says an organization billed by hand is', async () => {
        await render(<BillingView billing={{ mode: 'manual' }} block={null} {...handlers()} />)
        expect(text()).toContain('Billed by our team')
        expect(document.querySelector('a[href="mailto:help@rerun.build"]')).toBeTruthy()
    })

    it('greys the change out while a payment is due, with why', async () => {
        await render(<BillingView billing={stripe({ status: 'past_due' })} block={null} {...handlers()} />)
        expect(button('Change')!.disabled).toBe(true)
        expect(text()).toContain('Payment due')
    })

    it('takes a cancellation back', async () => {
        const actions = handlers()
        await render(<BillingView billing={stripe({ status: 'canceling', cancelAt: '2027-01-01T00:00:00.000Z' })} block={null} {...actions} />)
        await act(async () => button('Keep my subscription')!.click())
        expect(actions.onKeep).toHaveBeenCalledOnce()
    })

    it('subscribes an ended organization again for every workspace it kept', async () => {
        const actions = handlers()
        await render(<BillingView billing={stripe({ status: 'ended', seats: 6, activeWorkspaces: 8, endedAt: '2026-12-01T00:00:00.000Z', deletionAt: '2027-03-01T00:00:00.000Z' })} block={null} {...actions} />)
        expect(text()).toContain('Deleted on')
        await act(async () => button('Subscribe again')!.click())
        expect(actions.onRenew).toHaveBeenCalledExactlyOnceWith(8)
    })

    it('greys Subscribe again out while Rerun holds the organization', async () => {
        const actions = handlers()
        await render(<BillingView billing={stripe({ status: 'ended', endedAt: '2026-12-01T00:00:00.000Z', deletionAt: '2027-03-01T00:00:00.000Z', heldByRerun: true })} block="suspended" {...actions} />)
        expect(button('Subscribe again')!.disabled).toBe(true)
        await act(async () => button('Subscribe again')!.click())
        expect(actions.onRenew).not.toHaveBeenCalled()
    })
})
