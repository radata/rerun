'use client'

import { usePrefersReducedMotion } from '@rerun/ui/motion'
import { motion } from 'motion/react'
import { useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useEffect } from 'react'

import { useBrand } from '@/components/brand/BrandProvider'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { clearSearchParams } from '@/lib/clear-search-params'
import { HistoryIcon, XIcon } from '@/lib/icons'
import { rewindPalettesFor } from '@/lib/rewind/palettes'
import { cn } from '@/lib/utils'
import { useRewindStore } from '@/stores/rewind.store'

import { rewindInkStyle } from './palettes'
import { RewindStage } from './RewindStage'

// A link that opens the story: `?rewind`, from the email or the mobile app.
const REWIND_PARAM = 'rewind'

// Reads the workspace's Rewind once the board has settled, opens it the first time, and on its link.
export function useRewindLauncher(workspaceId: number | undefined, ready: boolean) {
    const searchParams = useSearchParams()
    const asked = searchParams.has(REWIND_PARAM)

    useEffect(() => {
        if (!ready || !workspaceId) return
        let cancelled = false
        void useRewindStore
            .getState()
            .load(workspaceId)
            .then(year => {
                if (cancelled) return
                if (asked) clearSearchParams(REWIND_PARAM)
                const store = useRewindStore.getState()
                if (year && (asked || !store.alreadySeen())) store.openRewind()
            })
        return () => {
            cancelled = true
        }
    }, [ready, workspaceId, asked])
}

// Waits in the corner of the board until the story is watched or the card is closed.
export function RewindCornerCard({ className }: { className?: string }) {
    const t = useTranslations('rewind.corner')
    const year = useRewindStore(s => s.year)
    const shown = useRewindStore(s => s.cornerShown)
    const brand = useBrand()
    const reducedMotion = usePrefersReducedMotion()
    if (!year || !shown) return null
    const palette = rewindPalettesFor(brand).intro

    return (
        <motion.div
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.94 }}
            animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            style={{ transformOrigin: 'bottom left' }}
            className={cn('relative w-[min(18rem,calc(100cqw-2rem))]', className)}
        >
            <div className="relative overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
                <button type="button" onClick={() => useRewindStore.getState().openRewind()} className="block w-full text-start transition-colors hover:bg-accent">
                    <span className="relative isolate flex aspect-video items-end overflow-hidden border-b border-border p-3 text-(--rw-ink)" style={rewindInkStyle(palette)}>
                        <RewindStage palette={palette} />
                        <span className="relative text-4xl leading-none font-semibold tracking-tight">{year.year}</span>
                    </span>
                    <span className="block p-3 pe-10 text-sm font-medium text-balance text-foreground">{t('title', { year: year.year })}</span>
                </button>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('dismiss')}
                    onClick={() => useRewindStore.getState().dismissCorner()}
                    className="absolute top-2 end-2 rounded-full bg-card shadow-sm ring-1 ring-border hover:bg-card"
                >
                    <XIcon />
                </Button>
            </div>
        </motion.div>
    )
}

export function RewindMenuItem() {
    const t = useTranslations('rewind.corner')
    const year = useRewindStore(s => s.year)
    if (!year) return null
    return (
        <DropdownMenuItem onSelect={() => useRewindStore.getState().openRewind()} className="gap-2 text-muted-foreground whitespace-nowrap">
            <HistoryIcon className="size-4" />
            {t('menu', { year: year.year })}
        </DropdownMenuItem>
    )
}
