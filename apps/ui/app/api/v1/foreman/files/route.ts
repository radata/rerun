import { foremanEngineFilesAction } from '@/app/api/_actions/foreman-file.actions'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { assertChiefOfStaff } from '@/lib/foreman/availability.server'
import { mobileApi, type ForemanEngineFiles } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const GET = apiRoute(mobileApi.getForemanEngineFiles, { auth: 'member' }, async ({ ctx }): Promise<ForemanEngineFiles> => {
    await assertChiefOfStaff(ctx.workspace.id)
    return { supported: await foremanEngineFilesAction() }
})
