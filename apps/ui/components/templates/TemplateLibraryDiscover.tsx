'use client'

import { useMemo } from 'react'
import { useTranslations } from 'next-intl'
import { TemplateLibraryGrid } from '@/components/templates/TemplateLibraryGrid'
import { TemplateLibrarySection, TemplateLibrarySectionLink } from '@/components/templates/TemplateLibrarySection'
import { TemplateTileSkeleton } from '@/components/templates/TemplateTileSkeleton'
import { Skeleton } from '@/components/ui/skeleton'
import type { LibraryTemplate } from '@/lib/templates/library'
import { COWORKERS_VIEW, hasViewerSignals, type LibraryView, newestFirst, rankForViewer, type ViewerSignals } from '@/lib/templates/library-view'

const PICKS = 4
const NEWEST = 4

export function TemplateLibraryDiscover({
    templates,
    signals,
    selectedSlug,
    isAdmin,
    onSelectTemplate,
    onView,
}: {
    templates: LibraryTemplate[]
    signals: ViewerSignals
    selectedSlug: string | null
    isAdmin: boolean
    onSelectTemplate: (slug: string) => void
    onView: (view: LibraryView) => void
}) {
    const t = useTranslations('templates.library.discover')

    const personal = hasViewerSignals(signals)
    const picks = useMemo(() => {
        if (personal) return rankForViewer(templates, signals).slice(0, PICKS)
        const featured = templates.filter(t => t.featured)
        return (featured.length > 0 ? featured : templates).slice(0, PICKS)
    }, [templates, signals, personal])
    // Whatever the picks above already show is left out, so the two grids never repeat a card.
    const newest = useMemo(() => newestFirst(templates.filter(t => !picks.includes(t))).slice(0, NEWEST), [templates, picks])

    const grid = (items: LibraryTemplate[], key: string) => (
        <TemplateLibraryGrid templates={items} selectedSlug={selectedSlug} showStatus={() => isAdmin} onSelectTemplate={onSelectTemplate} empty={false} filtered={false} revealKey={key} searching={false} />
    )
    const seeAll = <TemplateLibrarySectionLink onClick={() => onView(COWORKERS_VIEW)}>{t('seeAll')}</TemplateLibrarySectionLink>

    return (
        <div className="flex flex-col gap-8">
            {picks.length > 0 && (
                <TemplateLibrarySection title={personal ? t('forYou') : t('featured')} subtitle={personal ? t('forYouSubtitle') : t('featuredSubtitle')} action={seeAll}>
                    {grid(picks, 'picks')}
                </TemplateLibrarySection>
            )}

            {newest.length > 0 && (
                <TemplateLibrarySection title={t('justAdded')} subtitle={t('justAddedSubtitle')} action={seeAll}>
                    {grid(newest, 'newest')}
                </TemplateLibrarySection>
            )}
        </div>
    )
}

// Mirrors the page above: two sections of tiles.
export function TemplateLibraryDiscoverSkeleton() {
    return (
        <div className="flex flex-col gap-8">
            {Array.from({ length: 2 }).map((_, section) => (
                <div key={section} className="flex flex-col gap-4">
                    <div>
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="mt-2 h-3.5 w-56" />
                    </div>
                    <div className="grid grid-cols-1 gap-x-5 gap-y-8 @min-[28rem]:grid-cols-2 @min-[46rem]:grid-cols-3 @min-[62rem]:grid-cols-4">
                        {Array.from({ length: 4 }).map((_, i) => (
                            <TemplateTileSkeleton key={i} />
                        ))}
                    </div>
                </div>
            ))}
        </div>
    )
}
