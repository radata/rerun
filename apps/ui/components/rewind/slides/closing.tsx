'use client'

import { formatNumber } from '@rerun/i18n/format'
import { motion } from 'motion/react'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'

import { useBrand } from '@/components/brand/BrandProvider'

import type { RewindYear } from '../types'
import { BigCount, Kicker, Note, Plate, Rise, SlideBody } from './parts'

const WAR_AND_PEACE_WORDS = 587_000
const BOOKS_DRAWN_MAX = 12
const TYPE_INTERVAL_MS = 28

export function ReadingSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.reading')
    const locale = useLocale()
    const books = Math.max(1, Math.round(year.wordsWritten / WAR_AND_PEACE_WORDS))
    const drawn = Math.min(BOOKS_DRAWN_MAX, books)

    return (
        <SlideBody className="justify-between">
            <div className="flex flex-col gap-[5cqw]">
                <Kicker>{t('kicker')}</Kicker>
                <div>
                    <BigCount value={year.pagesRead} className="text-[18cqw]" />
                    <Rise delay={0.2}>
                        <p className="text-[5cqw] font-medium text-(--rw-ink)/90">{t('pages')}</p>
                    </Rise>
                </div>
                <div>
                    <BigCount value={year.wordsWritten} className="text-[18cqw]" />
                    <Rise delay={0.4}>
                        <p className="text-[5cqw] font-medium text-(--rw-ink)/90">{t('words')}</p>
                    </Rise>
                </div>
            </div>

            <div className="flex flex-col gap-[3cqw]">
                <div className="flex h-[24cqw] items-end gap-[1.2cqw]">
                    {Array.from({ length: drawn }, (_, index) => (
                        <motion.span
                            key={index}
                            className="w-[5cqw] rounded-[0.6cqw] bg-(--rw-ink)"
                            style={{ height: `${70 + ((index * 37) % 30)}%`, opacity: 0.55 + ((index * 13) % 45) / 100 }}
                            initial={{ y: '-140%', opacity: 0 }}
                            animate={{ y: 0 }}
                            transition={{ type: 'spring', stiffness: 260, damping: 18, delay: 1 + index * 0.08 }}
                        />
                    ))}
                </div>
                <Rise delay={1.8}>
                    <p className="text-[6cqw] leading-tight font-semibold text-balance">{t('books', { books })}</p>
                </Rise>
                <Note delay={2.1}>{t('files', { files: formatNumber(year.filesWritten, locale) })}</Note>
            </div>
        </SlideBody>
    )
}

function useTyped(text: string, startMs: number): string {
    const [count, setCount] = useState(0)
    useEffect(() => {
        let timer: ReturnType<typeof setInterval> | undefined
        const start = setTimeout(() => {
            timer = setInterval(() => setCount(value => (value >= text.length ? value : value + 1)), TYPE_INTERVAL_MS)
        }, startMs)
        return () => {
            clearTimeout(start)
            if (timer) clearInterval(timer)
        }
    }, [text, startMs])
    return text.slice(0, count)
}

export function MemorySlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.memory')
    const locale = useLocale()
    const typed = useTyped(year.memory?.content ?? '', 700)
    if (!year.memory) return null

    return (
        <SlideBody className="justify-center gap-[8cqw]">
            <Kicker>{t('kicker')}</Kicker>
            <p className="min-h-[50cqw] text-[8cqw] leading-[1.15] font-semibold tracking-tight">
                “{typed}
                <span className="ml-[0.5cqw] inline-block h-[7cqw] w-[0.8cqw] translate-y-[1cqw] animate-pulse bg-(--rw-ink)" />”
            </p>
            <Rise delay={2.4}>
                <Plate className="self-start text-[4cqw]">{t('recalls', { recalls: formatNumber(year.memory.recalls, locale), coworker: year.memory.coworker })}</Plate>
            </Rise>
        </SlideBody>
    )
}

export function PersonaSlide({ year }: { year: RewindYear }) {
    const t = useTranslations('rewind.persona')
    const brand = useBrand()
    const title = t(`${year.persona}.title`)
    // Word by word: a letter cut out of its word loses its joins in Arabic, and a split surrogate pair breaks.
    const words = title.split(' ')

    return (
        <SlideBody className="justify-center gap-[6cqw]">
            <Kicker>{t('kicker')}</Kicker>
            <h2 className="text-[16cqw] leading-[0.95] font-semibold tracking-tight" aria-label={title}>
                {words.map((word, index) => (
                    <motion.span
                        key={index}
                        aria-hidden
                        className="inline-block whitespace-pre"
                        initial={{ opacity: 0, y: '0.4em', rotateX: 90 }}
                        animate={{ opacity: 1, y: 0, rotateX: 0 }}
                        transition={{ delay: 0.4 + index * 0.18, duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
                    >
                        {index < words.length - 1 ? `${word} ` : word}
                    </motion.span>
                ))}
            </h2>
            <Rise delay={1.4}>
                <p className="text-[6cqw] leading-tight font-medium text-(--rw-ink) text-balance">{t(`${year.persona}.line`)}</p>
            </Rise>
            {year.topPercent !== null && (
                <motion.div
                    className="self-start"
                    initial={{ scale: 0.6, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ type: 'spring', stiffness: 200, damping: 14, delay: 2 }}
                >
                    <span className="inline-flex rounded-full bg-(--rw-ink) px-[5cqw] py-[2.4cqw] text-[4.4cqw] font-semibold text-(--rw-plate)">{t('top', { percent: year.topPercent, maker: brand.name })}</span>
                </motion.div>
            )}
        </SlideBody>
    )
}
