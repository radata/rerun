import 'server-only'

import { imageQuerySigned, signImageQuery } from '@/lib/og/image-signature'
import { capturePage } from '@/lib/og/shot'
import { REWIND_CARD_FORMATS } from '@rerun/contracts'

export type RewindCardFormat = (typeof REWIND_CARD_FORMATS)[number]

// Laid out at half size and captured at 2x: 1080 x 1920 for a story, 2400 x 1260 for a link preview.
export const REWIND_CARD_SIZE: Record<RewindCardFormat, { width: number; height: number }> = {
    story: { width: 540, height: 960 },
    og: { width: 1200, height: 630 },
}
const REWIND_CARD_SCALE = 2
const LINK_LIFE_MS = 5 * 60_000

export const isRewindCardFormat = (value: unknown): value is RewindCardFormat => REWIND_CARD_FORMATS.includes(value as RewindCardFormat)

// The render page draws the card of a workspace that has not made its Rewind public: only a short
// lived query our server signed opens it.
export function signedRewindCardQuery(workspaceId: number, format: RewindCardFormat, now = Date.now()): string {
    const params = new URLSearchParams({ w: String(workspaceId), format, exp: String(now + LINK_LIFE_MS) })
    params.sort()
    params.set('sig', signImageQuery(params.toString()))
    return params.toString()
}

export function readSignedRewindCard(search: URLSearchParams, now = Date.now()): { workspaceId: number; format: RewindCardFormat } | null {
    const signature = search.get('sig')
    const workspaceId = Number(search.get('w'))
    const format = search.get('format')
    const expires = Number(search.get('exp'))
    if (!signature || !Number.isInteger(workspaceId) || !isRewindCardFormat(format) || !(expires > now)) return null
    const signed = new URLSearchParams({ w: String(workspaceId), format, exp: String(expires) })
    signed.sort()
    return imageQuerySigned(signed.toString(), signature) ? { workspaceId, format } : null
}

// The card of the workspace's Rewind as a picture to keep, drawn by the screenshot service.
export async function rewindCardResponse(req: Request, workspaceId: number, format: RewindCardFormat, year: number): Promise<Response> {
    const size = REWIND_CARD_SIZE[format]
    const capture = await capturePage(`/render/rewind?${signedRewindCardQuery(workspaceId, format)}`, { requestUrl: req.url, ...size, scale: REWIND_CARD_SCALE, format: 'png', fresh: true })
    return new Response(new Uint8Array(capture.body), {
        headers: {
            'Content-Type': capture.contentType,
            'Content-Disposition': `attachment; filename="rewind-${year}.png"`,
            'Cache-Control': 'private, no-store',
        },
    })
}
