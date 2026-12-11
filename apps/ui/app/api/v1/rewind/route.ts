import { readRewindView } from '@/app/api/_services/rewind.service'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const GET = apiRoute(mobileApi.getRewind, { auth: 'member' }, async ({ ctx }) => readRewindView(ctx))
