'use client'

import { RERUN_BRAND, rewindBrandSchema, rewindYearSchema, type Brand, type RewindEmbedAction, type RewindYear } from '@rerun/contracts'
import { useEffect, useState } from 'react'
import { z } from 'zod'

import { BrandProvider } from '@/components/brand/BrandProvider'
import { rewindPalettesFor } from '@/lib/rewind/palettes'

import { RewindLooks } from './RewindLooks'
import { RewindStory } from './RewindStory'

// What the mobile app hands the page: before it loads (`window.rerunRewind`), then whenever it
// changes (a message), for instance once the Rewind is made public.
const embeddedSchema = z.object({ year: rewindYearSchema, brand: rewindBrandSchema, shared: z.boolean() })
type Embedded = { year: RewindYear; brand: Brand; shared: boolean }

declare global {
    interface Window {
        rerunRewind?: unknown
        ReactNativeWebView?: { postMessage: (message: string) => void }
    }
}

function readEmbedded(value: unknown): Embedded | null {
    const parsed = embeddedSchema.safeParse(typeof value === 'string' ? safeJson(value) : value)
    return parsed.success ? { ...parsed.data, brand: { ...RERUN_BRAND, ...parsed.data.brand } } : null
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text)
    } catch {
        return null
    }
}

const tell = (action: RewindEmbedAction) => window.ReactNativeWebView?.postMessage(JSON.stringify({ action }))

// The Rewind story inside the mobile app's web view: the same story as the web app, drawn from the
// year the app read through its own session. Its buttons ask the app, which downloads, shares and
// publishes natively.
export function EmbeddedRewind() {
    const [embedded, setEmbedded] = useState<Embedded | null>(null)

    useEffect(() => {
        const take = (value: unknown) => {
            const next = readEmbedded(value)
            if (next) setEmbedded(next)
        }
        take(window.rerunRewind)
        // Only the app's web view speaks to the page: another window that opens or frames it could
        // otherwise post a year of its own and have it told on our domain.
        if (!window.ReactNativeWebView) return
        const onMessage = (event: Event) => take((event as MessageEvent).data)
        window.addEventListener('message', onMessage)
        // Android delivers the app's messages on the document.
        document.addEventListener('message', onMessage)
        return () => {
            window.removeEventListener('message', onMessage)
            document.removeEventListener('message', onMessage)
        }
    }, [])

    if (!embedded) return <main className="h-dvh w-screen bg-black" />

    return (
        <BrandProvider brand={embedded.brand}>
            <RewindLooks year={embedded.year}>
                <main className="h-dvh w-screen overflow-hidden bg-black">
                    <RewindStory
                        year={embedded.year}
                        palettes={rewindPalettesFor(embedded.brand)}
                        share={{ download: () => tell('download'), copyLink: () => tell('copyLink'), share: () => tell('share'), stopSharing: embedded.shared ? () => tell('stopSharing') : undefined }}
                        onClose={() => tell('close')}
                    />
                </main>
            </RewindLooks>
        </BrandProvider>
    )
}
