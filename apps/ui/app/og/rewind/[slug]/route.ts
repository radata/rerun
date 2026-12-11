import { readSharedRewind } from '@/app/api/_services/rewind.service'
import { captureOgCard, OG_VERSION, ogFallbackResponse, readOgRequest } from '@/lib/og/capture'

export const runtime = 'nodejs'

// The link preview of a shared Rewind, drawn from what its page shows.
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
    const { slug } = await params
    const { format, fresh } = readOgRequest(req)
    if (!(await readSharedRewind(slug))) return ogFallbackResponse(req)

    return captureOgCard({
        req,
        renderPath: `/render/rewind?slug=${encodeURIComponent(slug)}&format=og&v=${OG_VERSION}`,
        cacheKey: `rewind:${slug}:${format}:${OG_VERSION}`,
        format,
        fresh,
        label: 'rewind',
    })
}
