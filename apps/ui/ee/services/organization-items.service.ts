import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { reportBestEffortFailure } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'
import { organizationSubscription, setOrganizationItems } from '@/ee/lib/billing/organization-items'

import { machineCountsOf, machineItemsFor } from './organization-machines.service'
import { proAppItemsFor, proAppSlotsOf } from './organization-pro-apps.service'

// After a workspace is archived, restored, deleted or detached, or the subscription renewed: what the
// organization pays for its Pro app accounts and its larger machines follows the workspaces that run.
// Never charged at once: a restore never fails on a card, the next invoice carries it. A failure here is
// logged, never in the way of what the caller did, and the next change puts it right.
export async function resyncOrganizationItems(supabase: SupabaseClient<Database>, organizationId: string): Promise<void> {
    try {
        const subscription = await organizationSubscription(supabase, organizationId)
        if (!subscription || subscription.status !== 'active') return
        const [slots, machines] = await Promise.all([proAppSlotsOf(supabase, organizationId), machineCountsOf(supabase, organizationId)])
        await setOrganizationItems(subscription, [...proAppItemsFor(slots), ...machineItemsFor(machines)], { charge: false })
    } catch (err) {
        reportBestEffortFailure(err, 'organizations.add-on-items', { organizationId })
    }
}
