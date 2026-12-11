'use client'

import { formatDate, formatDuration, formatNumber } from '@rerun/i18n/format'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { motion } from 'motion/react'
import { useLocale, useTranslations } from 'next-intl'

import type { RewindApp, RewindYear } from '../types'
import { Kicker, Plate, Rise, SlideBody } from './parts'

const TEAM_SHOWN = 4
const APPS_SHOWN = 5
const MINUTE = 60_000

export function MvpSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.mvp')
    const locale = useLocale()
    const [mvp, ...rest] = year.coworkers
    if (!mvp) return null
    const peak = Math.max(1, ...rest.map(coworker => coworker.runs))

    return (
        <SlideBody className="justify-between">
            <div className="flex flex-col items-center gap-[3cqw] text-center">
                <Kicker>{t('kicker')}</Kicker>
                <motion.div initial={{ scale: 0.2, rotate: -12, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 140, damping: 12, delay: 0.3 }}>
                    <AgentBuddy agentId={mvp.id} size={150} alive facing="right" />
                </motion.div>
                <Rise delay={0.8}>
                    <h2 className="text-[13cqw] leading-none font-semibold tracking-tight">{mvp.name}</h2>
                </Rise>
                <Rise delay={1}>
                    <p className="text-[4.4cqw] text-(--rw-ink)/90">{t('runs', { runs: formatNumber(mvp.runs, locale), hours: formatNumber(mvp.hours, locale) })}</p>
                </Rise>
                <Rise delay={1.2}>
                    <Plate className="text-[3.8cqw]">
                        {t('busiest', { date: formatDate(year.busiestDay.date, locale, { month: 'long', day: 'numeric', timeZone: 'UTC' }), runs: formatNumber(year.busiestDay.runs, locale) })}
                    </Plate>
                </Rise>
            </div>

            {rest.length > 0 && (
                <div className="flex flex-col gap-[2cqw]">
                    <Rise delay={1.5}>
                        <p className="text-[3.4cqw] tracking-[0.15em] text-(--rw-ink)/60 uppercase">{t('rest')}</p>
                    </Rise>
                    {rest.slice(0, TEAM_SHOWN).map((coworker, index) => (
                        <Rise key={coworker.id} delay={1.7 + index * 0.12} className="flex items-center gap-[3cqw]">
                            <AgentBuddy agentId={coworker.id} size={28} facing="right" />
                            <span className="w-[24cqw] truncate text-[4cqw] font-medium">{coworker.name}</span>
                            <span className="relative h-[1.6cqw] flex-1 overflow-hidden rounded-full bg-(--rw-ink)/15">
                                <motion.span
                                    className="absolute inset-y-0 left-0 rounded-full bg-(--rw-accent)"
                                    initial={{ width: 0 }}
                                    animate={{ width: `${(coworker.runs / peak) * 100}%` }}
                                    transition={{ delay: 1.9 + index * 0.12, duration: 0.8, ease: 'easeOut' }}
                                />
                            </span>
                            <span className="w-[14cqw] text-right text-[3.6cqw] text-(--rw-ink)/90 tabular-nums">{formatNumber(coworker.runs, locale)}</span>
                        </Rise>
                    ))}
                </div>
            )}
        </SlideBody>
    )
}

export function MarathonSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.marathon')
    const locale = useLocale()
    const { coworker, minutes, title } = year.longestRun

    return (
        <SlideBody className="justify-center gap-[6cqw]">
            <Kicker>{t('kicker')}</Kicker>
            <Rise delay={0.2}>
                <p className="text-[6cqw] text-(--rw-ink)/90">{t('lead', { coworker })}</p>
            </Rise>
            <motion.p
                className="text-[20cqw] leading-none font-semibold tracking-tight"
                initial={{ opacity: 0, letterSpacing: '0.2em' }}
                animate={{ opacity: 1, letterSpacing: '-0.02em' }}
                transition={{ delay: 0.4, duration: 1.2, ease: [0.16, 1, 0.3, 1] }}
            >
                {formatDuration(minutes * MINUTE, locale)}
            </motion.p>
            <div className="relative h-[2.4cqw] overflow-hidden rounded-full bg-(--rw-ink)/15">
                <motion.span
                    className="absolute inset-y-0 left-0 rounded-full bg-(--rw-accent)"
                    initial={{ width: 0 }}
                    animate={{ width: '100%' }}
                    transition={{ delay: 0.6, duration: 2.4, ease: 'linear' }}
                />
            </div>
            <Rise delay={1.4}>
                <p className="text-[6cqw] text-(--rw-ink)/90">{t('on')}</p>
            </Rise>
            {title && (
                <Rise delay={1.8}>
                    <Plate>
                        <p className="text-[6cqw] leading-tight font-semibold text-balance">“{title}”</p>
                    </Plate>
                </Rise>
            )}
        </SlideBody>
    )
}

export function AppsSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.apps')
    const locale = useLocale()
    const apps = year.apps.slice(0, APPS_SHOWN)
    const [top] = apps
    if (!top) return null

    return (
        <SlideBody className="justify-between">
            <div className="flex flex-col gap-[3cqw]">
                <Kicker>{t('kicker')}</Kicker>
                <Rise delay={0.2}>
                    <h2 className="text-[9cqw] leading-[1.05] font-semibold tracking-tight text-balance">{t('title', { app: top.name, calls: formatNumber(top.calls, locale) })}</h2>
                </Rise>
            </div>

            <div className="flex flex-col gap-[3cqw]">
                {apps.map((app, index) => (
                    <AppRow key={app.slug} app={app} rank={index + 1} share={app.calls / top.calls} delay={0.7 + index * 0.18} />
                ))}
            </div>
        </SlideBody>
    )
}

function AppRow({ app, rank, share, delay }: { app: RewindApp; rank: number; share: number; delay: number }) {
    const t = useTranslations('rewind.apps')
    const locale = useLocale()
    return (
        <motion.div
            className="flex items-center gap-[3cqw]"
            initial={{ y: -120, opacity: 0, rotate: -8 }}
            animate={{ y: 0, opacity: 1, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 220, damping: 15, delay }}
        >
            <span className="w-[6cqw] text-[5cqw] font-semibold text-(--rw-ink)/50 tabular-nums">{rank}</span>
            <span className="flex size-[13cqw] shrink-0 items-center justify-center rounded-[3cqw] bg-white p-[2.4cqw]">
                <img src={app.logo} alt="" className="size-full object-contain" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-[1cqw]">
                <span className="truncate text-[5cqw] font-semibold">{app.name}</span>
                <span className="relative h-[1.4cqw] overflow-hidden rounded-full bg-(--rw-ink)/15">
                    <motion.span
                        className="absolute inset-y-0 left-0 rounded-full bg-(--rw-accent)"
                        initial={{ width: 0 }}
                        animate={{ width: `${share * 100}%` }}
                        transition={{ delay: delay + 0.3, duration: 0.8, ease: 'easeOut' }}
                    />
                </span>
            </div>
            <span className="text-[3.6cqw] text-(--rw-ink)/90 tabular-nums">{t('calls', { calls: formatNumber(app.calls, locale) })}</span>
        </motion.div>
    )
}
