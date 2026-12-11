import { RewindUnavailableError, shareWorkspaceRewind, unshareWorkspaceRewind } from '@/app/api/_services/rewind.service'
import { ApiError, apiRoute } from '@/app/api/v1/_lib/api-route'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const POST = apiRoute(mobileApi.shareRewind, { auth: 'member' }, async ({ ctx }) => {
    try {
        return { shareUrl: await shareWorkspaceRewind(ctx) }
    } catch (err) {
        if (err instanceof RewindUnavailableError) throw new ApiError(404, 'This workspace has no Rewind to share.')
        throw err
    }
})

export const DELETE = apiRoute(mobileApi.unshareRewind, { auth: 'member' }, async ({ ctx }) => {
    await unshareWorkspaceRewind(ctx)
})
