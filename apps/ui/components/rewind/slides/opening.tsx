'use client'

import { calendarDaysBetween, formatNumber } from '@rerun/i18n/format'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { motion } from 'motion/react'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'

import { useBrand } from '@/components/brand/BrandProvider'

import { NIGHT_HOURS, type RewindYear } from '../types'
import { BigCount, Kicker, Note, Rise, SlideBody } from './parts'

const FULL_TIME_WEEK_HOURS = 40
const WEEKS_IN_YEAR = 52
// 47 worked weeks once holidays are taken.
const FULL_TIME_YEAR_HOURS = FULL_TIME_WEEK_HOURS * 47
const MAX_FIGURES = 5

// One person working full time for the year, filled from the feet up by the share of that year
// the coworkers covered.
function PersonFigure({ share, delay }: { share: number; delay: number }) {
    const locale = useLocale()
    const silhouette = (
        <>
            <circle cx="12" cy="7.5" r="4.5" />
            <path d="M3 23c0-5.2 4-9 9-9s9 3.8 9 9z" />
        </>
    )
    return (
        <div className="flex w-[22cqw] flex-col items-center gap-[1.5cqw]">
            <div className="relative aspect-square w-full">
                <svg viewBox="0 0 24 24" className="absolute inset-0 size-full fill-(--rw-ink)/15">
                    {silhouette}
                </svg>
                <motion.svg
                    viewBox="0 0 24 24"
                    className="absolute inset-0 size-full fill-(--rw-accent)"
                    initial={{ clipPath: 'inset(100% 0 0 0)' }}
                    animate={{ clipPath: `inset(${(1 - share) * 100}% 0 0 0)` }}
                    transition={{ delay, duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
                >
                    {silhouette}
                </motion.svg>
            </div>
            <span className="text-[3.4cqw] font-medium text-(--rw-ink)/80 tabular-nums">{formatNumber(share, locale, { style: 'percent' })}</span>
        </div>
    )
}
const INTRO_BUDDIES = 5

export function IntroSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.intro')
    const brand = useBrand()
    // Counted up to today while the year still runs, the first day included.
    const [today] = useState(() => Date.now())
    const days = year.startedOn ? calendarDaysBetween(new Date(year.startedOn), new Date(Math.min(today, Date.parse(`${year.year}-12-31`)))) + 1 : null
    const digits = String(year.year).split('')

    return (
        <SlideBody className="justify-between">
            <div className="flex flex-col gap-[3cqw]">
                <Kicker>{t('kicker', { year: year.year })}</Kicker>
                <Rise delay={0.2}>
                    <h2 className="text-[9cqw] leading-[1.05] font-semibold tracking-tight text-balance">{t('title', { workspace: year.workspaceName })}</h2>
                </Rise>
                {days !== null && (
                    <Note delay={0.35}>{t('firstDays', { days, maker: brand.name })}</Note>
                )}
            </div>

            <div className="flex text-[34cqw] leading-none font-semibold tracking-tighter">
                {digits.map((digit, index) => (
                    <motion.span
                        key={index}
                        initial={{ y: '60%', opacity: 0 }}
                        animate={{ y: 0, opacity: 1 }}
                        transition={{ type: 'spring', stiffness: 120, damping: 14, delay: 0.5 + index * 0.12 }}
                    >
                        {digit}
                    </motion.span>
                ))}
            </div>

            <div className="flex flex-col gap-[3cqw]">
                <div className="flex items-end gap-[2cqw]">
                    {year.coworkers.slice(0, INTRO_BUDDIES).map((coworker, index) => (
                        <motion.div
                            key={coworker.id}
                            initial={{ scale: 0, y: 20 }}
                            animate={{ scale: 1, y: 0 }}
                            transition={{ type: 'spring', stiffness: 260, damping: 16, delay: 1.1 + index * 0.1 }}
                        >
                            <AgentBuddy agentId={coworker.id} size={56} alive facing="right" />
                        </motion.div>
                    ))}
                </div>
                <Note delay={1.6}>{t('team', { count: year.coworkers.length })}</Note>
            </div>
        </SlideBody>
    )
}

export function HoursSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.hours')
    const locale = useLocale()
    const weeks = Math.round(year.hoursWorked / FULL_TIME_WEEK_HOURS)
    const fullTime = year.hoursWorked / FULL_TIME_YEAR_HOURS
    const figures = Math.min(MAX_FIGURES, Math.max(1, Math.ceil(fullTime)))

    return (
        <SlideBody className="justify-between">
            <div className="flex flex-col gap-[2cqw]">
                <Kicker>{t('kicker')}</Kicker>
                <BigCount value={year.hoursWorked} className="mt-[4cqw]" />
                <Rise delay={0.2}>
                    <p className="text-[6cqw] font-medium text-(--rw-ink)/90">{t('unit')}</p>
                </Rise>
            </div>

            <div className="flex flex-col gap-[3cqw]">
                <div className="flex items-end gap-[3cqw]">
                    {Array.from({ length: figures }, (_, index) => (
                        <PersonFigure key={index} share={Math.min(1, Math.max(0, fullTime - index))} delay={0.8 + index * 0.35} />
                    ))}
                </div>
                <Note delay={0.6}>{t('legend')}</Note>
            </div>

            <div className="flex flex-col gap-[2cqw]">
                <Rise delay={2.2}>
                    <p className="text-[6.4cqw] leading-tight font-semibold text-balance">
                        {weeks <= WEEKS_IN_YEAR ? t('weeks', { weeks }) : t('people', { people: formatNumber(fullTime, locale, { maximumFractionDigits: 1 }) })}
                    </p>
                </Rise>
                <Note delay={2.5}>{t('runs', { runs: formatNumber(year.runs, locale) })}</Note>
            </div>
        </SlideBody>
    )
}

const CLOCK_SIZE = 200
const CLOCK_INNER = 46
const CLOCK_DEPTH = 48

export function NightSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.night')
    const nightRuns = NIGHT_HOURS.reduce((sum, hour) => sum + (year.hourly[hour] ?? 0), 0)
    const percent = year.runs > 0 ? Math.round((nightRuns / year.runs) * 100) : 0
    const peak = Math.max(1, ...year.hourly)
    const center = CLOCK_SIZE / 2

    return (
        <SlideBody className="justify-between">
            <div className="flex flex-col gap-[2cqw]">
                <Kicker>{t('kicker')}</Kicker>
                <BigCount value={nightRuns} className="mt-[4cqw]" />
                <Rise delay={0.2}>
                    <p className="text-[5cqw] font-medium text-(--rw-ink)/90">{t('unit')}</p>
                </Rise>
            </div>

            <div className="relative mx-auto aspect-square w-[78%]">
                <svg viewBox={`0 0 ${CLOCK_SIZE} ${CLOCK_SIZE}`} className="size-full overflow-visible">
                    {year.hourly.map((count, hour) => {
                        const angle = (hour / 24) * Math.PI * 2 - Math.PI / 2
                        const length = 4 + (count / peak) * CLOCK_DEPTH
                        const night = NIGHT_HOURS.includes(hour)
                        const x1 = center + Math.cos(angle) * CLOCK_INNER
                        const y1 = center + Math.sin(angle) * CLOCK_INNER
                        const x2 = center + Math.cos(angle) * (CLOCK_INNER + length)
                        const y2 = center + Math.sin(angle) * (CLOCK_INNER + length)
                        return (
                            <motion.line
                                key={hour}
                                x1={x1}
                                y1={y1}
                                x2={x2}
                                y2={y2}
                                strokeWidth={6}
                                strokeLinecap="round"
                                style={{ stroke: night ? 'var(--rw-accent)' : 'var(--rw-ink)', strokeOpacity: night ? 1 : 0.22 }}
                                initial={{ pathLength: 0 }}
                                animate={{ pathLength: 1 }}
                                transition={{ delay: 0.6 + hour * 0.05, duration: 0.6, ease: 'easeOut' }}
                            />
                        )
                    })}
                    <text x={center} y={center - CLOCK_INNER + 16} textAnchor="middle" className="fill-(--rw-ink)/60 text-[8px]">
                        {t('midnight')}
                    </text>
                    <text x={center} y={center + CLOCK_INNER - 10} textAnchor="middle" className="fill-(--rw-ink)/60 text-[8px]">
                        {t('noon')}
                    </text>
                </svg>
            </div>

            <Rise delay={2}>
                <p className="text-[6.4cqw] leading-tight font-semibold text-balance">{t('share', { percent })}</p>
            </Rise>
        </SlideBody>
    )
}
