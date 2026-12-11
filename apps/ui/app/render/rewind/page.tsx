import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { readPublicRewind, readSharedRewind } from '@/app/api/_services/rewind.service'
import { BrandProvider } from '@/components/brand/BrandProvider'
import { OgReadyMarker } from '@/components/og/OgReadyMarker'
import { RewindLooks } from '@/components/rewind/RewindLooks'
import { RewindShareCard } from '@/components/rewind/RewindShareCard'
import { workspaceBrand } from '@/lib/brand/workspace'
import { isRewindCardFormat, readSignedRewindCard, REWIND_CARD_SIZE, type RewindCardFormat } from '@/lib/rewind/card'
import { rewindPalettesFor } from '@/lib/rewind/palettes'

// Rendering surface for the screenshot service: the share card of a Rewind at its exact size. A
// shared one is read by the slug of its public page; one not shared, by a short lived signed query.
export const metadata: Metadata = {
    title: 'Rewind render',
    robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

type Search = { [key: string]: string | string[] | undefined }

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

async function cardOf(search: Search): Promise<{ workspaceId: number; format: RewindCardFormat; year: Awaited<ReturnType<typeof readPublicRewind>> } | null> {
    const slug = first(search.slug)
    const format = first(search.format)
    if (slug && isRewindCardFormat(format)) {
        const shared = await readSharedRewind(slug)
        return shared && { workspaceId: shared.workspaceId, format, year: shared.year }
    }
    const params = new URLSearchParams(Object.entries(search).flatMap(([key, value]) => (first(value) === undefined ? [] : [[key, first(value)!]])))
    const signed = readSignedRewindCard(params)
    return signed && { ...signed, year: await readPublicRewind(signed.workspaceId) }
}

export default async function RewindRenderPage({ searchParams }: { searchParams: Promise<Search> }) {
    const card = await cardOf(await searchParams)
    if (!card?.year) notFound()
    const brand = await workspaceBrand(card.workspaceId)
    const size = REWIND_CARD_SIZE[card.format]

    return (
        <main className="overflow-hidden bg-black" style={size}>
            {/* The dev overlay renders in the corner of the viewport, so it lands inside the capture. */}
            <style>{'nextjs-portal{display:none}'}</style>
            <BrandProvider brand={brand}>
                <RewindLooks year={card.year}>
                    <RewindShareCard year={card.year} palette={rewindPalettesFor(brand).share} format={card.format} className="size-full" />
                </RewindLooks>
            </BrandProvider>
            <OgReadyMarker />
        </main>
    )
}
