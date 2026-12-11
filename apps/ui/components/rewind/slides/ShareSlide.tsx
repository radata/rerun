'use client'

import { useTranslations } from 'next-intl'
import { useState } from 'react'

import { CopyIcon, DownloadIcon, Share2Icon } from '@/lib/icons'

import type { RewindPalette } from '../palettes'
import { RewindShareCard } from '../RewindShareCard'
import type { RewindYear } from '../types'
import { Kicker, Rise, SlideBody } from './parts'

// What the buttons under the card do where the story plays: the app downloads, publishes and shares,
// the public page only passes its link on. A button without its action is not shown.
export type RewindShareActions = {
    download?: () => Promise<void> | void
    copyLink?: () => Promise<void> | void
    share?: () => Promise<void> | void
    // Shown once the Rewind is public: takes its page down.
    stopSharing?: () => Promise<void> | void
}

export function ShareSlide({ year, palette, actions: handlers = {} }: { year: RewindYear; palette: RewindPalette; actions?: RewindShareActions }) {
    const t = useTranslations('rewind.share')
    const [pending, setPending] = useState<keyof RewindShareActions | null>(null)
    const stopSharing = handlers.stopSharing
    const all = [
        { key: 'download' as const, icon: DownloadIcon, label: t('download') },
        { key: 'copyLink' as const, icon: CopyIcon, label: t('copyLink') },
        { key: 'share' as const, icon: Share2Icon, label: t('share') },
    ] satisfies { key: keyof RewindShareActions; icon: unknown; label: string }[]
    const actions = all.flatMap(action => {
        const run = handlers[action.key]
        return run ? [{ ...action, run }] : []
    })
    const press = async (key: keyof RewindShareActions, run: () => Promise<void> | void) => {
        if (pending) return
        setPending(key)
        try {
            await run()
        } finally {
            setPending(null)
        }
    }

    return (
        <SlideBody className="items-center justify-between gap-[4cqw] pt-[14cqw]">
            <Kicker>{t('kicker')}</Kicker>
            <Rise delay={0.2} className="flex min-h-0 w-full flex-1 items-center justify-center [container-type:size]">
                <RewindShareCard
                    year={year}
                    palette={palette}
                    format="story"
                    className="rounded-[4cqw] shadow-2xl ring-1 ring-(--rw-ink)/15"
                    style={{ width: 'min(100cqw, calc(100cqh * 9 / 16))' }}
                />
            </Rise>
            <Rise delay={0.5} className="flex w-full flex-wrap justify-center gap-[2.4cqw]">
                {actions.map(({ key, icon: Icon, label, run }) => (
                    <button
                        key={key}
                        type="button"
                        data-rewind-control
                        disabled={pending !== null}
                        aria-busy={pending === key}
                        onClick={() => void press(key, run)}
                        className="inline-flex min-h-11 items-center gap-[2cqw] rounded-full bg-(--rw-ink) px-[5cqw] py-[2.6cqw] text-[3.8cqw] font-semibold text-(--rw-plate) transition-opacity hover:opacity-90 disabled:opacity-60"
                    >
                        <Icon className="size-[4.4cqw]" />
                        {label}
                    </button>
                ))}
                {stopSharing && (
                    <span className="flex w-full justify-center">
                        <button
                            type="button"
                            data-rewind-control
                            disabled={pending !== null}
                            onClick={() => void press('stopSharing', stopSharing)}
                            className="min-h-11 rounded-full bg-(--rw-plate)/40 px-[4cqw] py-[1.6cqw] text-[3.2cqw] text-(--rw-ink)/85 transition-colors hover:bg-(--rw-plate)/60 disabled:opacity-60"
                        >
                            {t('stopSharing')}
                        </button>
                    </span>
                )}
            </Rise>
        </SlideBody>
    )
}
