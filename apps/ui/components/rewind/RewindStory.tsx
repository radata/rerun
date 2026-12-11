'use client'

import { AnimatePresence, motion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'

import { ChevronLeftIcon, ChevronRightIcon, Music, Volume2, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { rewindInkStyle, WRAPPED_PALETTES, type RewindPalette, type RewindPaletteSet } from './palettes'
import { RewindStage } from './RewindStage'
import type { RewindSlideId } from './slide-ids'
import { RewindSoundtrack } from './soundtrack'
import { MemorySlide, PersonaSlide, ReadingSlide } from './slides/closing'
import { HoursSlide, IntroSlide, NightSlide } from './slides/opening'
import { ShareSlide, type RewindShareActions } from './slides/ShareSlide'
import { AppsSlide, MarathonSlide, MvpSlide } from './slides/team'
import type { RewindYear } from './types'

const SLIDE_MS = 7000
// A press longer than this holds the story; a shorter one is a tap that moves it.
const HOLD_MS = 220
const INK_MS = 1.2

type Slide = { id: RewindSlideId; render: (stage: { palette: RewindPalette }) => ReactElement; lasts: number | null }

function rewindSlides(year: RewindYear, share?: RewindShareActions): Slide[] {
    const slides: (Slide | null)[] = [
        { id: 'intro', render: () => <IntroSlide year={year} />, lasts: SLIDE_MS },
        { id: 'hours', render: () => <HoursSlide year={year} />, lasts: SLIDE_MS },
        { id: 'night', render: () => <NightSlide year={year} />, lasts: SLIDE_MS },
        year.coworkers.length > 0 ? { id: 'mvp', render: () => <MvpSlide year={year} />, lasts: SLIDE_MS } : null,
        { id: 'marathon', render: () => <MarathonSlide year={year} />, lasts: SLIDE_MS },
        year.apps.length > 0 ? { id: 'apps', render: () => <AppsSlide year={year} />, lasts: SLIDE_MS } : null,
        { id: 'reading', render: () => <ReadingSlide year={year} />, lasts: SLIDE_MS },
        year.memory ? { id: 'memory', render: () => <MemorySlide year={year} />, lasts: SLIDE_MS + 2000 } : null,
        { id: 'persona', render: () => <PersonaSlide year={year} />, lasts: SLIDE_MS },
        { id: 'share', render: stage => <ShareSlide year={year} palette={stage.palette} actions={share} />, lasts: null },
    ]
    return slides.filter(slide => slide !== null)
}

type RewindStoryProps = {
    year: RewindYear
    palettes?: RewindPaletteSet
    share?: RewindShareActions
    onClose?: () => void
    className?: string
}

export function RewindStory({ year, palettes = WRAPPED_PALETTES, share, onClose, className }: RewindStoryProps) {
    const t = useTranslations('rewind.story')
    const slides = rewindSlides(year, share)
    const [index, setIndex] = useState(0)
    const [held, setHeld] = useState(false)
    const pressedAt = useRef<number | null>(null)
    const slide = slides[index]
    const palette = palettes[slide.id]
    const soundtrack = useRef<RewindSoundtrack | null>(null)
    const [sound, setSound] = useState(false)

    // Started from the tap itself: a browser plays no sound a person did not ask for.
    const toggleSound = () => {
        if (soundtrack.current) {
            soundtrack.current.stop()
            soundtrack.current = null
            setSound(false)
            return
        }
        const track = new RewindSoundtrack()
        track.start(slide.id, palette.energy)
        soundtrack.current = track
        setSound(true)
    }

    useEffect(() => soundtrack.current?.setChapter(slide.id, palette.energy), [slide.id, palette.energy])
    useEffect(() => () => soundtrack.current?.stop(), [])

    const go = useCallback((next: number) => setIndex(Math.max(0, Math.min(slides.length - 1, next))), [slides.length])

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'ArrowRight') go(index + 1)
            else if (event.key === 'ArrowLeft') go(index - 1)
            else if (event.key === 'Escape') onClose?.()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [go, index, onClose])

    const onPointerDown = (event: React.PointerEvent) => {
        if ((event.target as HTMLElement).closest('[data-rewind-control]')) return
        pressedAt.current = Date.now()
        setHeld(true)
    }
    const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
        setHeld(false)
        const startedAt = pressedAt.current
        pressedAt.current = null
        if (startedAt === null || Date.now() - startedAt > HOLD_MS) return
        const bounds = event.currentTarget.getBoundingClientRect()
        go(event.clientX - bounds.left < bounds.width / 3 ? index - 1 : index + 1)
    }

    return (
        <div className={cn('@container/story relative flex size-full items-center justify-center gap-4 bg-black', className)} role="region" aria-roledescription="story" aria-label={t('label', { year: year.year })}>
            <StoryArrow side="previous" disabled={index === 0} onClick={() => go(index - 1)} label={t('previous')} />

            <motion.div
                className="@container relative isolate h-full w-full touch-none overflow-hidden text-(--rw-ink) select-none @xl/story:aspect-[9/16] @xl/story:h-[min(100%,56rem)] @xl/story:w-auto @xl/story:rounded-3xl"
                initial={false}
                animate={rewindInkStyle(palette) as Record<string, string>}
                transition={{ duration: INK_MS, ease: [0.65, 0, 0.35, 1] }}
                onPointerDown={onPointerDown}
                onPointerUp={onPointerUp}
                onPointerLeave={() => setHeld(false)}
            >
                <RewindStage palette={palette} position={index} />

                <AnimatePresence mode="wait">
                    <motion.div
                        key={slide.id}
                        className="absolute inset-0"
                        initial={{ opacity: 0, y: 16, filter: 'blur(8px)' }}
                        animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                        exit={{ opacity: 0, y: -12, filter: 'blur(8px)' }}
                        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                    >
                        {slide.render({ palette })}
                    </motion.div>
                </AnimatePresence>

                <div className="absolute inset-x-0 top-0 flex flex-col gap-[3cqw] px-[4cqw] pt-[4cqw]">
                    <div className="flex gap-[1.2cqw]">
                        {slides.map((item, position) => (
                            <ProgressBar
                                key={item.id}
                                state={position < index ? 'done' : position > index ? 'ahead' : 'current'}
                                lasts={item.lasts}
                                held={held}
                                onDone={() => go(index + 1)}
                            />
                        ))}
                    </div>
                    <div className="flex items-center justify-end gap-[2cqw]">
                        <button
                            type="button"
                            data-rewind-control
                            aria-label={sound ? t('soundOff') : t('soundOn')}
                            aria-pressed={sound}
                            onClick={toggleSound}
                            className="flex size-11 items-center justify-center rounded-full bg-(--rw-plate)/40 text-(--rw-ink) transition-colors hover:bg-(--rw-plate)/60"
                        >
                            {sound ? <Volume2 className="size-5" /> : <Music className="size-5 opacity-70" />}
                        </button>
                    {onClose && (
                        <button
                            type="button"
                            data-rewind-control
                            aria-label={t('close')}
                            onClick={onClose}
                            className="flex size-11 items-center justify-center rounded-full bg-(--rw-plate)/40 text-(--rw-ink) transition-colors hover:bg-(--rw-plate)/60"
                        >
                            <XIcon className="size-5" />
                        </button>
                    )}
                    </div>
                </div>
            </motion.div>

            <StoryArrow side="next" disabled={index === slides.length - 1} onClick={() => go(index + 1)} label={t('next')} />
        </div>
    )
}

function ProgressBar({ state, lasts, held, onDone }: { state: 'done' | 'current' | 'ahead'; lasts: number | null; held: boolean; onDone: () => void }) {
    const fill = useRef<HTMLSpanElement>(null)
    const animation = useRef<Animation | null>(null)
    const done = useRef(onDone)
    useEffect(() => {
        done.current = onDone
    })

    useEffect(() => {
        const element = fill.current
        if (!element) return
        animation.current?.cancel()
        animation.current = null
        if (state !== 'current') {
            element.style.transform = state === 'done' ? 'scaleX(1)' : 'scaleX(0)'
            return
        }
        if (lasts === null) {
            element.style.transform = 'scaleX(1)'
            return
        }
        const running = element.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: lasts, fill: 'forwards', easing: 'linear' })
        running.onfinish = () => done.current()
        animation.current = running
        return () => running.cancel()
    }, [state, lasts])

    useEffect(() => {
        if (held) animation.current?.pause()
        else animation.current?.play()
    }, [held])

    return (
        <span className="relative h-[0.8cqw] min-h-[3px] flex-1 overflow-hidden rounded-full bg-(--rw-ink)/25">
            <span ref={fill} className="absolute inset-0 origin-left rounded-full bg-(--rw-ink)" style={{ transform: 'scaleX(0)' }} />
        </span>
    )
}

function StoryArrow({ side, disabled, onClick, label }: { side: 'previous' | 'next'; disabled: boolean; onClick: () => void; label: string }) {
    const Icon = side === 'previous' ? ChevronLeftIcon : ChevronRightIcon
    return (
        <button
            type="button"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            className="hidden size-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 disabled:opacity-30 @xl/story:flex"
        >
            <Icon className="size-5" />
        </button>
    )
}
