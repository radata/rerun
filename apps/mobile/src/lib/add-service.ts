import type { Caller } from '@/api/client'
import { installService } from '@/api/services'
import { runConnect } from '@/lib/oauth-connect'

type AddOutcome = { status: 'added' } | { status: 'needs_config'; message: string } | { status: 'web_only' } | { status: 'cancelled' } | { status: 'error'; message: string }

// A paid app picks its account in a web-only picker; everything else connects from the phone.
const APP_ONLY_ON_WEB = 'app'

// Puts an app on a coworker: with the values typed for its method, then, when it asks for a sign-in,
// through the in-app browser. A thrown error stays the caller's to word.
export async function addService(caller: Caller, agentId: string, slug: string, values: Record<string, string>, authMethodId?: string): Promise<AddOutcome> {
    const result = await installService(caller, agentId, slug, values, authMethodId)
    if (result.status === 'installed') return { status: 'added' }
    if (result.status === 'needs_config') return { status: 'needs_config', message: result.message }
    if (result.pendingAuth === APP_ONLY_ON_WEB) return { status: 'web_only' }
    const outcome = await runConnect(caller, agentId, slug)
    return outcome.status === 'connected' ? { status: 'added' } : outcome
}
