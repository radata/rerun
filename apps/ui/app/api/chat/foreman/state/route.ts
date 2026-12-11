import { hasChiefOfStaff } from '@rerun/contracts'

import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { clientOf } from '@/app/api/v1/_lib/client-platform'
import { brandOf } from '@/lib/foreman/phase'
import { loadForemanState } from '@/lib/foreman/state'
import { readWelcomeState } from '@/lib/onboarding/welcome.server'
import { resolveForemanSurface } from '@/lib/foreman/surface.server'

// Where the workspace stands, for the browser and the app: which Chief of Staff the column talks to,
// before the first message.
export async function GET(req: Request): Promise<Response> {
    let ctx: Awaited<ReturnType<typeof requireWorkspaceContext>>
    try {
        ctx = await requireWorkspaceContext()
    } catch {
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const state = await loadForemanState(ctx, null)
    // A workspace that still owes the welcome page reached the board without the page's redirect:
    // switched to in another tab, or opened by a link naming it. The column sends it there rather
    // than opening a conversation.
    if (state.phase !== 'companion' && (await readWelcomeState(ctx)).needed) return Response.json({ phase: state.phase, firstName: state.firstName, surface: 'onboarding', greet: false, welcome: true })
    const surface = await resolveForemanSurface(ctx.workspace.id, state, { canClaim: !ctx.authUser.is_anonymous })
    // A white label workspace has no Chief of Staff. The web still reads the machine in `surface` (its
    // inbox needs one) and hides the Chief by the brand; the app, whose older builds only know this
    // answer, reads that there is none to talk to.
    if (!hasChiefOfStaff(brandOf(state))) return Response.json({ phase: state.phase, firstName: state.firstName, surface: clientOf(req) ? 'none' : surface, greet: false })
    // The welcome page just handed over: the Chief of Staff on the engine owes them its first words.
    const greet = surface === 'engine' && !!state.answers.onboarding?.greetPending
    return Response.json({ phase: state.phase, firstName: state.firstName, surface, greet, ...(state.foreman.name ? { name: state.foreman.name } : {}) })
}
