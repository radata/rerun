import type { AddonKey } from '@rerun/contracts'

// Paid apps follow the workspace the way a Shopify app follows its store: frozen while the box is
// archived, uninstalled once the box is gone for good.
export type AppStatus = 'active' | 'frozen' | 'uninstalled'

export type AppConnectionStatus = 'connecting' | 'connected' | 'needs_reconnect' | 'paused' | 'deleted'

export const APP_SLUGS = ['linkedin', 'whatsapp', 'slack'] as const

export type AppSlug = (typeof APP_SLUGS)[number]

export const APP_ADDON_KEYS: Record<AppSlug, AddonKey> = { linkedin: 'linkedin_slot', whatsapp: 'whatsapp_slot', slack: 'slack_slot' }

// The paid apps an organization may hand its client workspaces. It gives each one a number of slots
// (accounts, or coworkers in the client's Slack) from its console, held in `workspace_apps.slots` and
// billed to the organization.
export const ORGANIZATION_APP_SLUGS = ['whatsapp', 'linkedin', 'slack'] as const satisfies readonly AppSlug[]

export type OrganizationAppSlug = (typeof ORGANIZATION_APP_SLUGS)[number]

export function isOrganizationAppSlug(slug: AppSlug): slug is OrganizationAppSlug {
    return (ORGANIZATION_APP_SLUGS as readonly AppSlug[]).includes(slug)
}

export function isAppSlug(value: string | null | undefined): value is AppSlug {
    return !!value && (APP_SLUGS as readonly string[]).includes(value)
}

// The way back from the Checkout of a lifetime workspace's first slot: `?app=<slug>` reopens the app,
// `slots_session` is the session to settle without waiting for the webhook.
export const PAID_APP_PARAM = 'app'
export const SLOTS_CHECKOUT_PARAM = 'slots_session'
// How long the "Add to Slack" link a coworker is given still lets it in.
export const SLACK_ALLOW_LINK_TTL_MS = 60 * 60_000
// Back from Slack's allow page: how it went, and for which coworker.
export const SLACK_RESULT_PARAM = 'slack_result'
export const SLACK_COWORKER_PARAM = 'slack_coworker'

// Every connection still bound to the workspace takes a slot, the ones waiting for a reconnect or
// paused included: the slot is what they come back into.
export const SLOT_HOLDING_STATUSES: readonly AppConnectionStatus[] = ['connecting', 'connected', 'needs_reconnect', 'paused']

export const WORKSPACE_APP_COLUMNS = ['workspace_id', 'app_slug', 'status', 'slots', 'trial_ends_at', 'trial_reminder_sent_at', 'trial_settled_at', 'frozen_at'] as const

export const APP_CONNECTION_COLUMNS = [
    'id',
    'workspace_id',
    'app_slug',
    'provider_account_id',
    'provider_member_id',
    'label',
    'connected_by',
    'status',
    'paused_until',
    'pause_reason',
    'last_event_at',
    'created_at',
] as const
