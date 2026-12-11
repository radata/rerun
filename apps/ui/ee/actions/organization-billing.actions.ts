'use server'

import { MACHINE_SIZES, type MachineSize } from '@rerun/contracts'
import { z } from 'zod'

import {
    changeOrganizationSeats,
    createOrganizationPortalUrl,
    createOrganizationRenewalCheckout,
    keepOrganizationSubscription,
    loadOrganizationBilling,
    quoteOrganizationSeats,
    type OrganizationBilling,
    type SeatsChange,
    type SeatsQuote,
} from '@/ee/services/organization-billing.service'
import { requireActiveOrganization, requireOrganizationContext } from '@/ee/services/organization-context.service'
import { resizeOrganizationWorkspace } from '@/ee/services/organization-machines.service'
import { createOrganizationCheckout, readOrganizationCheckout, requireStartingAccount, slugAvailability, type CheckoutReturn, type SlugAvailability } from '@/ee/services/organization-signup.service'
import { AppError, failure, type ActionFailure, type ErrorCode } from '@/lib/i18n/action-error'
import { createServiceRoleClient } from '@/supabase/serviceRole'

type Result<T = unknown> = ({ ok: true } & T) | ActionFailure

const seatsSchema = z.number().int().min(1).max(1000)
const sessionIdSchema = z.string().min(3).max(200)
const workspaceIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const startSchema = z.object({ name: z.string().max(200), slug: z.string().max(100), workspaces: seatsSchema })

// What an agency reads is one of ours: a Stripe or a database error stays in the logs.
async function attempt<T extends object>(work: () => Promise<T>, fallback: ErrorCode = 'generic'): Promise<Result<T>> {
    try {
        return { ok: true, ...(await work()) }
    } catch (err) {
        if (err instanceof AppError) return failure(err.code, err.params)
        if (err instanceof z.ZodError) return failure('invalidRequest')
        console.error('[organizations] billing action failed', err)
        return failure(fallback)
    }
}

// --- Signing up -----------------------------------------------------------------------------------

export async function checkOrganizationSlugAction(slug: string): Promise<Result<{ availability: SlugAvailability }>> {
    return attempt(async () => {
        await requireStartingAccount()
        return { availability: await slugAvailability(createServiceRoleClient(), z.string().max(100).parse(slug).trim()) }
    })
}

export async function startOrganizationAction(start: { name: string; slug: string; workspaces: number }): Promise<Result<{ url: string }>> {
    return attempt(() => createOrganizationCheckout(startSchema.parse(start)))
}

export async function readOrganizationCheckoutAction(sessionId: string): Promise<Result<CheckoutReturn>> {
    return attempt(() => readOrganizationCheckout(sessionIdSchema.parse(sessionId)))
}

// --- The console's Billing ------------------------------------------------------------------------

export async function loadOrganizationBillingAction(): Promise<Result<{ billing: OrganizationBilling }>> {
    return attempt(async () => ({ billing: await loadOrganizationBilling(await requireOrganizationContext('owner')) }))
}

export async function quoteOrganizationSeatsAction(seats: number): Promise<Result<{ quote: SeatsQuote }>> {
    return attempt(async () => ({ quote: await quoteOrganizationSeats(await requireActiveOrganization('owner'), seatsSchema.parse(seats)) }))
}

export async function changeOrganizationSeatsAction(seats: number): Promise<Result<SeatsChange>> {
    return attempt(async () => changeOrganizationSeats(await requireActiveOrganization('owner'), seatsSchema.parse(seats)))
}

// The card and the invoices stay reachable while the organization is suspended: that is how it pays.
export async function openOrganizationPortalAction(): Promise<Result<{ url: string }>> {
    return attempt(async () => ({ url: await createOrganizationPortalUrl(await requireOrganizationContext('owner')) }))
}

export async function keepOrganizationSubscriptionAction(): Promise<Result> {
    return attempt(async () => {
        await keepOrganizationSubscription(await requireActiveOrganization('owner'))
        return {}
    })
}

export async function renewOrganizationAction(workspaces: number): Promise<Result<{ url: string }>> {
    return attempt(async () => createOrganizationRenewalCheckout(await requireOrganizationContext('owner'), seatsSchema.parse(workspaces)))
}

// --- The size of a client's machine ---------------------------------------------------------------

// A larger machine is billed to the organization: owners only. `requestId` is minted once per click, so a
// retry of the same click charges once.
export async function resizeOrganizationWorkspaceAction(workspaceId: number, size: MachineSize, requestId: string): Promise<Result> {
    return attempt(async () => {
        await resizeOrganizationWorkspace(await requireActiveOrganization('owner'), workspaceIdSchema.parse(workspaceId), z.enum(MACHINE_SIZES).parse(size), z.guid().parse(requestId))
        return {}
    }, 'resizeMachineFailed')
}
