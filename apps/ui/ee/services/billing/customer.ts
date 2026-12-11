import { requestLocale } from '@/lib/i18n/request-locale'
import { DEFAULT_LOCALE, PSEUDO_LOCALE } from '@rerun/i18n'
import { realEmail } from '@/lib/auth/placeholder-email'
import { refuseManagedWorkspace } from '@/app/api/_auth/managed-workspace'
import { requireWorkspaceId } from '@/app/api/_auth/ownership'
import { selectWorkspaceMembers } from '@/app/api/_auth/workspace-members'
import { stripe } from '@/ee/lib/billing/stripe'
import type { Database } from '@/app/api/database.types'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { getServerSession } from '@/supabase/session/getServerSession'
import { selectMany, selectSingle } from '@/supabase/supabase-helpers'

// Resolve (and lazily create) the Stripe customer for the caller's workspace.
// The customer id is persisted on the workspace so subsequent checkouts and the
// portal reuse it, and the webhook can map events back to the workspace.
export async function ensureStripeCustomer(): Promise<{ workspaceId: number; customerId: string }> {
    const workspaceId = await requireWorkspaceId()
    const { session } = await getServerSession()
    const supabase = createServiceRoleClient()

    const { data: workspace } = await selectSingle(supabase, 'workspaces', ['id', 'name', 'stripe_customer_id', 'organization_id'] as const, { id: workspaceId })
    // The last word on every checkout: an organization pays for this workspace.
    refuseManagedWorkspace(workspace)
    if (workspace?.stripe_customer_id) return { workspaceId, customerId: workspace.stripe_customer_id }

    // Outside a request (a job) there is no browser to ask: English.
    const locale = await requestLocale().catch(() => DEFAULT_LOCALE)
    const customer = await stripe.customers.create({
        email: realEmail(session?.email) ?? undefined,
        name: workspace?.name ?? undefined,
        metadata: { workspace_id: String(workspaceId) },
        // Stripe writes the invoices and the receipts it emails in this language. Prices stay in USD.
        preferred_locales: [locale === PSEUDO_LOCALE ? DEFAULT_LOCALE : locale],
    })

    const { error } = await supabase.from('workspaces').update<Database['public']['Tables']['workspaces']['Update']>({ stripe_customer_id: customer.id }).eq('id', workspaceId)
    if (error) throw new Error(`Failed to persist Stripe customer: ${error.message}`)

    return { workspaceId, customerId: customer.id }
}

// A customer created by an account that had no address yet, one born from a phone number, gets the
// address that account confirms later, so its invoices have somewhere to go. A customer that
// already carries one is left alone: it may be a teammate's.
export async function syncStripeCustomerEmail(userId: string, email: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: memberships } = await selectWorkspaceMembers(supabase, ['workspace_id'] as const, { user_id: userId })
    const workspaceIds = (memberships ?? []).map(membership => membership.workspace_id)
    if (!workspaceIds.length) return

    const { data: workspaces } = await selectMany(supabase, 'workspaces', ['stripe_customer_id'] as const, { id: workspaceIds })
    for (const { stripe_customer_id: customerId } of workspaces ?? []) {
        if (!customerId) continue
        const customer = await stripe.customers.retrieve(customerId)
        if (customer.deleted || realEmail(customer.email)) continue
        await stripe.customers.update(customerId, { email })
    }
}

// A Checkout session rendered by the app (`ui_mode: 'elements'`) cannot be confirmed for a customer
// without an email, and the dialog has no field for one. An account born from a phone number lends
// its placeholder, which syncStripeCustomerEmail replaces once the account confirms a real address.
export async function ensureCustomerEmail(customerId: string): Promise<void> {
    const { session } = await getServerSession()
    if (!session?.email) return
    const customer = await stripe.customers.retrieve(customerId)
    if (customer.deleted || customer.email) return
    await stripe.customers.update(customerId, { email: session.email })
}
