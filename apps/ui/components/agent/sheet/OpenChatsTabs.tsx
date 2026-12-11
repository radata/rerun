'use client'

import { closestCenter, DndContext, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent, type Modifier } from '@dnd-kit/core'
import { horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { BorderBeam } from '@rerun/ui'
import { StatusDot, useScrollFade } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { isGeneralTab, type SessionTab } from '@/hooks/useSessionTabs'
import { ATTENTION_STATUSES } from '@/lib/board/attention'
import type { SessionStatus } from '@/lib/board/types'
import { MessagesSquare, PencilIcon, PlusIcon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useBoardStore } from '@/stores/board.store'

import { TabRenameField, type SessionRename } from './SessionRename'

export type TabState = 'live' | 'needs' | 'quiet'

export function tabStateOf(status: SessionStatus | undefined): TabState {
    if (status === 'working') return 'live'
    if (status && ATTENTION_STATUSES.has(status)) return 'needs'
    return 'quiet'
}

type OpenChatsTabsProps = {
    tabs: SessionTab[]
    activeIndex: number
    onSelect: (index: number) => void
    onClose: (index: number) => void
    // Every other thread closes but the ones still working.
    onCloseOthers?: (index: number) => void
    onCreate: () => void
    // Without it the threads keep their places: none is dragged.
    onMove?: (from: number, to: number) => void
    // Without it the tabs are read-only: no rename by double-click, no menu on right-click.
    rename?: SessionRename
    // Conversations that are not the board's sessions (the Chief of Staff's threads) say their own status.
    statusOf?: (tab: SessionTab) => SessionStatus | undefined
    // The conversations its coworker's number counts: General, behind another tab, says it holds one.
    unseenIds?: ReadonlySet<string>
}

/**
 * The coworker's open conversations, left-aligned under the pills: General pinned first, out of the
 * row that scrolls, then the open threads, the active one on a muted fill, the others as plain text.
 * Too many to fit, the row scrolls and only the edge still hiding a tab fades. A thread is renamed
 * where its title stands: the tab turns into a field, and a save that failed says so under the row.
 * A thread is dragged left or right to another place, never before General.
 */
export function OpenChatsTabs({ tabs, activeIndex, onSelect, onClose, onCloseOthers, onCreate, onMove, rename, statusOf, unseenIds }: OpenChatsTabsProps) {
    const t = useTranslations('agent.openChatsTabs')
    const tRename = useTranslations('agent.sessionRename')
    const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
    const fadeMask = useScrollFade(scroller, { axis: 'x' })
    const sessions = useBoardStore(s => s.sessions)
    const statusById = useMemo(() => new Map(sessions.map(session => [session.id, session.status])), [sessions])

    useEffect(() => {
        scroller?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    }, [scroller, activeIndex])

    const general = isGeneralTab(tabs[0]) ? tabs[0] : null
    const offset = general ? 1 : 0
    const threads = tabs.slice(offset)

    const stateOf = (tab: SessionTab): TabState => tabStateOf(statusOf ? statusOf(tab) : tab.id ? statusById.get(tab.id) : undefined)

    const renaming = rename?.rename
    const renameFailed = renaming?.status === 'error' && threads.some(tab => tab.id === renaming.id)

    return (
        <div className="flex flex-col gap-1">
            <div className="flex w-full items-center gap-1 px-3">
                {general && (
                    <>
                        <MainChatTab active={activeIndex === 0} unseen={!!general.id && !!unseenIds?.has(general.id)} onSelect={() => onSelect(0)} />
                        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
                    </>
                )}
                <div ref={setScroller} className="min-w-0 overflow-x-auto [scrollbar-width:none]" style={{ maskImage: fadeMask, WebkitMaskImage: fadeMask }}>
                    <SortableThreads uids={threads.map(tab => tab.uid)} onMove={onMove && ((from, to) => onMove(from + offset, to + offset))}>
                        {threads.map((tab, i) => {
                            const index = i + offset
                            const sessionId = tab.id
                            if (rename && renaming && sessionId && renaming.id === sessionId) {
                                return (
                                    <SortableThread key={tab.uid} uid={tab.uid} sortable={!!onMove} disabled>
                                        <TabRenameField title={tab.title} status={renaming.status} focus={renaming.focus} onSubmit={title => void rename.submit(sessionId, title)} onCancel={rename.cancel} />
                                    </SortableThread>
                                )
                            }
                            return (
                                <SortableThread key={tab.uid} uid={tab.uid} sortable={!!onMove}>
                                    <ThreadTab
                                        tab={tab}
                                        active={index === activeIndex}
                                        state={stateOf(tab)}
                                        onSelect={() => onSelect(index)}
                                        onClose={() => onClose(index)}
                                        onCloseOthers={onCloseOthers && threads.length > 1 ? () => onCloseOthers(index) : undefined}
                                        onRename={rename && sessionId ? () => rename.start(sessionId) : undefined}
                                        renamable={!!rename}
                                    />
                                </SortableThread>
                            )
                        })}
                    </SortableThreads>
                </div>
                <button
                    type="button"
                    aria-label={t('newThread')}
                    onClick={onCreate}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                >
                    <PlusIcon className="size-3.5" />
                </button>
            </div>
            {renameFailed && (
                <p role="alert" className="px-4 text-[11px] text-destructive">
                    {tRename('failed')}
                </p>
            )}
        </div>
    )
}

// Left and right only, and never past the first or last thread: held against the edge, the row scrolls
// to its end and no further.
const alongTheRow: Modifier = ({ transform, draggingNodeRect, containerNodeRect }) => {
    if (!draggingNodeRect || !containerNodeRect) return { ...transform, y: 0 }
    const x = Math.min(Math.max(transform.x, containerNodeRect.left - draggingNodeRect.left), containerNodeRect.right - draggingNodeRect.right)
    return { ...transform, x, y: 0 }
}

// A click, a double-click and the close button still answer: the mouse drags once it has moved a few
// pixels, a finger once it has held the tab a moment, so a swipe still scrolls the row.
function SortableThreads({ uids, onMove, children }: { uids: string[]; onMove?: (from: number, to: number) => void; children: ReactNode }) {
    const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }))
    // The same id on the server and in the browser: dnd-kit counts its own otherwise, and they differ.
    const id = useId()
    const row = <div className="flex w-max items-center gap-1">{children}</div>
    if (!onMove) return row
    const end = ({ active, over }: DragEndEvent) => {
        if (over && active.id !== over.id) onMove(uids.indexOf(String(active.id)), uids.indexOf(String(over.id)))
    }
    return (
        <DndContext id={id} sensors={sensors} collisionDetection={closestCenter} modifiers={[alongTheRow]} onDragEnd={end}>
            <SortableContext items={uids} strategy={horizontalListSortingStrategy}>
                {row}
            </SortableContext>
        </DndContext>
    )
}

function SortableThread({ uid, sortable, disabled = false, children }: { uid: string; sortable: boolean; disabled?: boolean; children: ReactNode }) {
    if (!sortable) return children
    return (
        <DraggableThread uid={uid} disabled={disabled}>
            {children}
        </DraggableThread>
    )
}

// The click that ends a drag opens nothing: the tab under the pointer is no longer the one pressed.
function DraggableThread({ uid, disabled, children }: { uid: string; disabled: boolean; children: ReactNode }) {
    const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: uid, disabled })
    const dragged = useRef(false)
    useEffect(() => {
        if (isDragging) dragged.current = true
    }, [isDragging])
    const swallowClick = (event: MouseEvent) => {
        if (!dragged.current) return
        dragged.current = false
        event.preventDefault()
        event.stopPropagation()
    }
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Translate.toString(transform), transition }}
            {...listeners}
            onMouseDownCapture={() => (dragged.current = false)}
            onClickCapture={swallowClick}
            className={cn('relative shrink-0', isDragging && 'z-10 cursor-grabbing [&_*]:cursor-grabbing')}
        >
            {children}
        </div>
    )
}

type ThreadTabProps = {
    tab: SessionTab
    active: boolean
    state: TabState
    onSelect: () => void
    onClose: () => void
    // Undefined when no other thread is open.
    onCloseOthers?: () => void
    // Undefined on a tab nobody has spoken in yet: there is no conversation to rename.
    onRename?: () => void
    renamable: boolean
}

function ThreadTab({ tab, active, state, onSelect, onClose, onCloseOthers, onRename, renamable }: ThreadTabProps) {
    const t = useTranslations('agent.openChatsTabs')
    const tRename = useTranslations('agent.sessionRename')
    const chip = (
        <div
            data-active={active}
            className={cn(
                'group relative flex h-7 shrink-0 items-center gap-1 rounded-md ps-2.5 pe-1 text-xs transition-colors',
                active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
            )}
        >
            <button type="button" onClick={onSelect} onDoubleClick={onRename} className="flex min-w-0 items-center gap-1.5 after:absolute after:inset-0 after:rounded-md after:content-['']">
                <StateDot state={state} />
                <span className="max-w-[160px] truncate">{tab.title}</span>
            </button>
            <button
                type="button"
                aria-label={t('closeTab', { title: tab.title })}
                onClick={onClose}
                className={cn('relative z-10 flex size-5 shrink-0 items-center justify-center rounded hover:bg-background/60', !active && 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100')}
            >
                <XIcon className="size-3" />
            </button>
        </div>
    )
    if (!renamable) return chip
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>{chip}</ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem disabled={!onRename} onSelect={onRename}>
                    <PencilIcon className="size-4" />
                    {tRename('rename')}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={onClose}>
                    <XIcon className="size-4" />
                    {t('closeTabMenu')}
                </ContextMenuItem>
                <ContextMenuItem disabled={!onCloseOthers} onSelect={onCloseOthers}>
                    <XIcon className="size-4" />
                    {t('closeOtherTabs')}
                </ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    )
}

/**
 * The main chat's tab sits outside the threads' scrolling row, so it never scrolls away nor closes.
 * A beam sets it apart from the threads' tabs: it spins in the brand color while it is the one open,
 * and pauses where it is in the default color otherwise. Two beams fade into each other, so the
 * color changes without the ring jumping.
 */
function MainChatTab({ active, unseen, onSelect }: { active: boolean; unseen: boolean; onSelect: () => void }) {
    const t = useTranslations('agent.openChatsTabs')
    const tList = useTranslations('agent.agentChatsList')
    const animationPlayState = active ? 'running' : 'paused'
    return (
        <button
            type="button"
            data-general-tab
            data-active={active}
            onClick={onSelect}
            className={cn('relative flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors', active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}
        >
            <BorderBeam pattern="arcs" animated className={cn('transition-opacity duration-500', active && 'opacity-0')} style={{ animationPlayState }} />
            <BorderBeam pattern="arcs" tone="brand" animated glow className={cn('transition-opacity duration-500', !active && 'opacity-0')} style={{ animationPlayState }} />
            <MessagesSquare className={cn('size-3.5 transition-colors', active && 'text-brand-text')} />
            {t('general')}
            {unseen && <StatusDot tone="brand" label={tList('notOpened')} />}
        </button>
    )
}

export function StateDot({ state, className }: { state: TabState; className?: string }) {
    if (state === 'quiet') return null
    return (
        <span className={cn('relative flex size-1.5 shrink-0', className)}>
            {state === 'live' && <span className="absolute inset-0 animate-ping rounded-full bg-success/70" />}
            <span className={cn('relative size-1.5 rounded-full', state === 'live' ? 'bg-success' : 'bg-warning')} />
        </span>
    )
}
