'use client'

import { BorderBeam } from '@rerun/ui'
import { ScrollFade, useScrollFade } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { CalendarClock, HandIcon, MessageCircle, MessageSquareIcon, PlusIcon, SearchIcon, UsersIcon, WebhookIcon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { routinePlace, type ThreadPlace } from './thread-groups'
import { EmptyLine, ThreadsSearch, type ThreadsBodyProps } from './ThreadsParts'

type RailPlace = { place: ThreadPlace; label: string; count: number | null; icon: ReactNode; attention?: boolean; failed?: boolean }

/**
 * A wide panel with a rail. The rail names every place a thread can be, each routine among them,
 * with its count; the list beside it shows that place alone. On a phone the rail turns into a row of
 * chips above the list. The search hides behind a magnifier next to New thread and takes the title's
 * place when it opens; while it holds text, the list shows what it found among every thread.
 */
export function ThreadsRail(props: ThreadsBodyProps) {
    const t = useTranslations('agent.agentChatsList')
    const { place, onPlaceChange, needs, needsCount, markAllRead, chatsCount, fromCoworkersCount, routines, listed, archived, byDay, skeleton, loadMore, query, onQueryChange, scrollRef, onCreateNew, onClose, pinned } = props
    const title = props.labels?.title ?? t('title')
    const create = props.labels?.create ?? t('newThread')
    const [searchOpen, setSearchOpen] = useState(false)
    const [chipsRow, setChipsRow] = useState<HTMLDivElement | null>(null)
    const chipsFade = useScrollFade(chipsRow, { axis: 'x' })

    const searched = query.trim().length > 0
    const searching = searchOpen || searched
    const shown = searched ? null : place

    const places: RailPlace[] = [
        { place: 'needs', label: t('places.needsYou'), count: needsCount, icon: <HandIcon className="size-3.5" />, attention: needsCount > 0 },
        { place: 'chats', label: t('places.chats'), count: chatsCount, icon: <MessageSquareIcon className="size-3.5" /> },
        // Always there: the conversations another coworker opened on the engine alone are not counted.
        { place: 'coworkers', label: t('places.fromCoworkers'), count: fromCoworkersCount || null, icon: <UsersIcon className="size-3.5" /> },
    ]
    const routinePlaces: RailPlace[] = routines.map(routine => ({
        place: routinePlace(routine),
        label: routine.name,
        count: routine.runs,
        icon: routine.source === 'trigger' ? <WebhookIcon className="size-3.5" /> : <CalendarClock className="size-3.5" />,
        failed: routine.lastFailed,
    }))
    const choose = (next: ThreadPlace) => {
        onQueryChange('')
        setSearchOpen(false)
        onPlaceChange(next)
    }

    return (
        <div className="flex min-h-0 flex-col">
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
                {searching ? (
                    <div className="min-w-0 flex-1">
                        <ThreadsSearch query={query} onQueryChange={onQueryChange} className="h-7" autoFocus onDismiss={() => setSearchOpen(false)} />
                    </div>
                ) : (
                    <>
                        <span className="me-auto flex items-center gap-2 ps-1 text-sm font-semibold">
                            <MessageCircle className="size-4 text-muted-foreground" />
                            {title}
                        </span>
                        <Button aria-label={t('search')} variant="ghost" size="icon-sm" onClick={() => setSearchOpen(true)} className="shrink-0">
                            <SearchIcon className="size-4" />
                        </Button>
                    </>
                )}
                <Button size="sm" onClick={onCreateNew} aria-label={create} className="shrink-0">
                    <PlusIcon className="size-3.5" />
                    <span className="max-sm:hidden">{create}</span>
                </Button>
                <Button aria-label={t('close')} variant="ghost" size="icon-sm" onClick={onClose} className="shrink-0">
                    <XIcon className="size-4" />
                </Button>
            </div>
            <div className="flex min-h-0 flex-col sm:h-[min(440px,calc(100dvh-12rem))] sm:flex-row">
                <ScrollFade className="hidden w-44 shrink-0 border-e border-border sm:block">
                    <nav aria-label={title} className="flex flex-col gap-0.5 p-2">
                        {places.map(item => (
                            <RailItem key={item.place} item={item} active={shown === item.place} onClick={() => choose(item.place)} />
                        ))}
                        {routinePlaces.length > 0 && <p className="px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('places.automations')}</p>}
                        {routinePlaces.map(item => (
                            <RailItem key={item.place} item={item} active={shown === item.place} onClick={() => choose(item.place)} />
                        ))}
                    </nav>
                </ScrollFade>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div ref={setChipsRow} className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pt-2 [scrollbar-width:none] sm:hidden" style={{ maskImage: chipsFade, WebkitMaskImage: chipsFade }}>
                        {[...places, ...routinePlaces].map(item => (
                            <span key={item.place} className="relative shrink-0 rounded-full">
                                {item.attention && <BorderBeam pattern="arcs" tone="orange" animated glow className="rounded-full" />}
                                <Chip selected={shown === item.place} onClick={() => choose(item.place)}>
                                    {item.label} {item.count !== null && <span className="ms-1 tabular-nums opacity-60">{item.count}</span>}
                                </Chip>
                            </span>
                        ))}
                    </div>
                    {shown === 'needs' && needsCount > 0 && <div className="flex shrink-0 justify-end px-3 pt-1.5">{markAllRead}</div>}
                    <ScrollFade scrollRef={scrollRef} className="max-h-[420px] min-h-0 flex-1 px-2 pb-2 sm:max-h-none">
                        <div className="space-y-0.5">
                            {shown === 'needs' && (needsCount > 0 ? needs : <EmptyLine>{t('emptyNeeds')}</EmptyLine>)}
                            {shown === 'chats' && pinned}
                            {shown !== 'needs' && listed === null && skeleton}
                            {shown !== 'needs' && listed !== null && (listed.length > 0 ? byDay(listed) : !(shown === 'chats' && pinned) && <EmptyLine>{searched ? t('noMatch') : shown === 'chats' ? t('emptyChats') : t('emptyThreads')}</EmptyLine>)}
                            {shown !== 'needs' && listed !== null && loadMore}
                            {shown === 'chats' && listed !== null && archived}
                        </div>
                    </ScrollFade>
                </div>
            </div>
        </div>
    )
}

function RailItem({ item, active, onClick }: { item: RailPlace; active: boolean; onClick: () => void }) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-current={active ? 'page' : undefined}
            className={cn('relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs transition-colors', active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground')}
        >
            {item.attention && <BorderBeam pattern="arcs" tone="orange" animated glow />}
            <span className={cn('shrink-0', item.attention && 'text-attention')}>{item.icon}</span>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.failed && <span className="size-1.5 shrink-0 rounded-full bg-destructive" />}
            {item.count !== null && <span className={cn('shrink-0 tabular-nums', item.attention ? 'font-semibold text-attention' : 'text-muted-foreground/70')}>{item.count}</span>}
        </button>
    )
}
