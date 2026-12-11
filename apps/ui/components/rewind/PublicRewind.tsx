'use client'

import type { Brand } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { BrandProvider } from '@/components/brand/BrandProvider'
import { rewindPalettesFor } from '@/lib/rewind/palettes'

import { RewindLooks } from './RewindLooks'
import { RewindStory } from './RewindStory'
import type { RewindYear } from './types'

// The story of a shared Rewind, as anyone with its link sees it: no memory, and the buttons of its
// last slide pass the link on.
export function PublicRewind({ year, brand }: { year: RewindYear; brand: Brand }) {
    const t = useTranslations('rewind.share')
    const copy = async () => {
        await navigator.clipboard.writeText(window.location.href).then(
            () => {
                toast.success(t('copied'))
            },
            () => {
                toast.error(t('copyFailed'))
            },
        )
    }
    const share = async () => {
        if (typeof navigator.share !== 'function') return copy()
        await navigator.share({ url: window.location.href, title: t('shareTitle', { year: year.year }) }).catch(() => {})
    }

    return (
        <BrandProvider brand={brand}>
            <RewindLooks year={year}>
                <main className="h-dvh w-screen overflow-hidden bg-black pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
                    <RewindStory year={year} palettes={rewindPalettesFor(brand)} share={{ copyLink: copy, share }} />
                </main>
            </RewindLooks>
        </BrandProvider>
    )
}
