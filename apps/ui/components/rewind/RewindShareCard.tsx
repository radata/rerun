'use client'

import { formatNumber } from '@rerun/i18n/format'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { useLocale, useTranslations } from 'next-intl'
import type { CSSProperties } from 'react'

import { BrandLogo } from '@/components/brand/BrandLogo'
import { useBrand } from '@/components/brand/BrandProvider'
import { cn } from '@/lib/utils'

import { rewindInkStyle, type RewindPalette } from './palettes'
import { RewindStage } from './RewindStage'
import { Chip } from './slides/parts'
import type { RewindYear } from './types'

const SHARED_APPS = 3

export type RewindShareFormat = 'story' | 'og'

// The picture people post: numbers and coworker names only, never a memory nor a client's name.
// 1080 x 1920 for a story, 1200 x 630 for the link preview of the public page.
export function RewindShareCard({ year, palette, format, className, style }: { year: RewindYear; palette: RewindPalette; format: RewindShareFormat; className?: string; style?: CSSProperties }) {
    const t = useTranslations('rewind')
    const locale = useLocale()
    const brand = useBrand()
    const [mvp] = year.coworkers
    const apps = year.apps.slice(0, SHARED_APPS)

    const header = (
        <Chip beam className="items-center gap-[2cqw] py-[1cqw] pr-[3cqw] pl-[1cqw]">
            <BrandLogo size="sm" compact className="overflow-hidden rounded-full" />
            <span className={cn('font-medium tracking-[0.2em] text-(--rw-ink) uppercase', format === 'story' ? 'text-[3cqw]' : 'text-[1.5cqw]')}>{t('intro.kicker', { year: year.year })}</span>
        </Chip>
    )
    const hours = (
        <div>
            <p className={cn('leading-[0.9] font-semibold tracking-tight tabular-nums', format === 'story' ? 'text-[22cqw]' : 'text-[11cqw]')}>{formatNumber(year.hoursWorked, locale)}</p>
            <Chip className={cn('mt-[1cqw] font-medium', format === 'story' ? 'px-[3cqw] py-[1.2cqw] text-[3.6cqw]' : 'px-[1.5cqw] py-[0.6cqw] text-[1.8cqw]')}>
                {t('share.hours')} · {formatNumber(year.runs, locale)} {t('share.runs')}
            </Chip>
        </div>
    )
    const team = (
        <div className={cn('flex items-center', format === 'story' ? 'gap-[4cqw]' : 'gap-[2cqw]')}>
            {mvp && (
                <div className="flex min-w-0 items-center gap-[2cqw]">
                    <AgentBuddy agentId={mvp.id} size={format === 'story' ? 64 : 48} facing="right" />
                    <div>
                        <p className={cn('text-(--rw-ink)/75 uppercase', format === 'story' ? 'text-[2.6cqw] tracking-[0.15em]' : 'text-[1.3cqw] tracking-[0.15em]')}>{t('share.mvp')}</p>
                        <p className={cn('font-semibold', format === 'story' ? 'text-[5cqw]' : 'text-[2.6cqw]')}>{mvp.name}</p>
                    </div>
                </div>
            )}
            <div className="ml-auto flex shrink-0 gap-[1.5cqw]" aria-label={t('share.apps')}>
                {apps.map(app => (
                    <span key={app.slug} className={cn('flex items-center justify-center rounded-[22%] bg-white', format === 'story' ? 'size-[10cqw] p-[2cqw]' : 'size-[5cqw] p-[1cqw]')}>
                        <img src={app.logo} alt={app.name} className="size-full object-contain" />
                    </span>
                ))}
            </div>
        </div>
    )
    const persona = <p className={cn('leading-none font-semibold tracking-tight', format === 'story' ? 'text-[11cqw]' : 'text-[5.5cqw]')}>{t(`persona.${year.persona}.title`)}</p>
    const footer = (
        <Chip className={format === 'story' ? 'px-[3cqw] py-[1.2cqw] text-[2.8cqw]' : 'px-[1.5cqw] py-[0.6cqw] text-[1.4cqw]'}>
            {t('share.made', { maker: brand.name })} · {year.workspaceName}
        </Chip>
    )

    return (
        <div className={cn('@container relative isolate overflow-hidden bg-(--rw-plate) text-(--rw-ink)', format === 'story' ? 'aspect-[9/16]' : 'aspect-[1200/630]', className)} style={{ ...rewindInkStyle(palette), ...style }}>
            <RewindStage palette={palette} />
            {format === 'story' ? (
                <div className="relative flex h-full flex-col justify-between p-[7cqw]">
                    {header}
                    <div className="flex flex-col gap-[3cqw]">
                        <Chip className="px-[3cqw] py-[1.2cqw] text-[3.4cqw]">{t('persona.kicker')}</Chip>
                        {persona}
                    </div>
                    {hours}
                    <div className="rounded-[4cqw] bg-(--rw-plate)/55 p-[4cqw] ring-1 ring-(--rw-ink)/10">{team}</div>
                    {footer}
                </div>
            ) : (
                <div className="relative grid h-full grid-cols-2 gap-[4cqw] p-[5cqw]">
                    <div className="flex flex-col justify-between">
                        {header}
                        <div className="flex flex-col gap-[1.5cqw]">
                            <Chip className="px-[1.5cqw] py-[0.6cqw] text-[1.7cqw]">{t('persona.kicker')}</Chip>
                            {persona}
                        </div>
                        {footer}
                    </div>
                    <div className="flex flex-col justify-end gap-[3cqw]">
                        {hours}
                        <div className="rounded-[2cqw] bg-(--rw-plate)/55 p-[2cqw] ring-1 ring-(--rw-ink)/10">{team}</div>
                    </div>
                </div>
            )}
        </div>
    )
}
