import { mobileApi, type CoworkerSticker, type StickerIconPage } from '@rerun/contracts'

import { ApiError, hub, type Caller } from '@/api/client'

// The icon a sticker names, as an SVG document drawn in currentColor; null when the pack of the
// install has no icon of that name.
export async function fetchStickerIcon(caller: Caller, name: string): Promise<string | null> {
    try {
        return (await hub(mobileApi.getStickerIcon, { ...caller, params: { name } })).svg
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
    }
}

// The icons a sticker is picked from, a page at a time: the popular ones first, or the ones `q` finds.
export async function listStickerIcons(caller: Caller, q: string, offset: number): Promise<StickerIconPage> {
    return hub(mobileApi.listStickerIcons, { ...caller, query: { ...(q && { q }), offset } })
}

// A picture picked for a sticker, shrunk by the hub into the sticker's square.
export async function shrinkStickerPicture(caller: Caller, base64: string): Promise<CoworkerSticker> {
    return hub(mobileApi.shrinkStickerPicture, { ...caller, body: { data: base64 } })
}
