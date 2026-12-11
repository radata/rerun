import { readPublicRewind } from '@/app/api/_services/rewind.service'
import { ApiError, apiRoute } from '@/app/api/v1/_lib/api-route'
import { rewindCardResponse } from '@/lib/rewind/card'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// The share card of the workspace's Rewind as a picture to keep: the web app downloads it, the mobile
// app hands it to the share sheet. Nothing of it is made public.
export const GET = apiRoute(mobileApi.getRewindCard, { auth: 'member' }, async ({ req, ctx, query }) => {
    const year = await readPublicRewind(ctx.workspace.id)
    if (!year) throw new ApiError(404, 'This workspace has no Rewind to show.')
    return rewindCardResponse(req, ctx.workspace.id, query.format, year.year)
})
