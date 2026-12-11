import type { ForemanFunnel } from '@/stores/foreman.store'

type LinkWorkspace = { onboarded_at: string | null }

// A workspace never onboarded goes through the arrival funnel: its column presents what the link
// brought, the link's own dialog would sit on top of it.
function inArrivalFunnel(workspace: LinkWorkspace): boolean {
    return !workspace.onboarded_at
}

// `park`: the slug waits for a later load. With the Chief of Staff, the page also waits for its phase
// (`unknown` until it answers) and never opens by itself during the funnel.
export function templateLinkStepOf(workspace: LinkWorkspace, { waitlisted, funnel }: { waitlisted: boolean; funnel: ForemanFunnel }): 'park' | 'wait' | 'open' {
    if (waitlisted || inArrivalFunnel(workspace)) return 'park'
    return funnel === 'companion' ? 'open' : 'wait'
}

// Behind the waitlist wall, the page would stay open over it with its trial button: it is closed too.
export function shareLinkStepOf(workspace: LinkWorkspace, waitlisted: boolean): 'park_and_close' | 'park' | 'open' {
    if (waitlisted) return 'park_and_close'
    return inArrivalFunnel(workspace) ? 'park' : 'open'
}
