import { getPublishedAction } from '@/app/api/_actions/publish.actions'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { loadPublished, memberTicketUrl } from '@/lib/published/gate'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

// The page shown live in the app's chat: the same round trip as /published-auth on the web, answered
// as an address the app's web view loads, since it holds no session of the app. No address where pages
// have no host of their own: the app then shows the link as its card.
export const GET = apiRoute(mobileApi.openPublishedPage, { auth: 'member' }, async ({ params, ctx }) => {
    const [reachable, entry] = await Promise.all([getPublishedAction(params.slug), loadPublished(params.slug)])
    if (!reachable || !entry || entry.workspace_id !== ctx.workspace.id) return { url: null }
    return { url: await memberTicketUrl(entry, ctx.userId) }
})
