'use client'

import { SlackIcon } from '@rerun/ui/experts'
import { InboxRow } from '@rerun/ui/inbox'
import { Badge, StatusDot } from '@rerun/ui/primitives'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast as notify } from 'sonner'

import { adoptEngineSessionAction, listAgentThreadPlacesAction, listArchivedAgentSessionsAction } from '@/app/api/_actions/session.actions'
import type { SessionHistoryEntry, ThreadPlaces } from '@rerun/contracts'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipDisabledReason, TooltipLabeled } from '@/components/ui/tooltip'
import { useAgentLiveSessions } from '@/hooks/useAgentLiveSessions'
import { useAttentionSessions } from '@/hooks/useAttentionSessions'
import { useCountedUnseenSessionIds } from '@/hooks/useUnseenGroups'
import { isAutomatedSource } from '@/lib/chat/history-filter'
import { ArchiveIcon, CalendarClock, CheckCheckIcon, EllipsisIcon, InboxIcon, LoaderIcon, PencilIcon, Trash2Icon, WebhookIcon } from '@/lib/icons'
import { messageDayLabel, messageTime } from '@/lib/time'
import { cn } from '@/lib/utils'
import { useBoardStore } from '@/stores/board.store'

import { ChatRowRenameField, useSessionRename, type SessionRename } from './SessionRename'
import { ArchivedThreads, InboxThreadActions, InboxThreadMenu, useThreadArchive, type ThreadRowActions } from './ThreadArchive'
import { inPlace, requestOfPlace, type ThreadPlace } from './thread-groups'
import type { ThreadsLabels } from './ThreadsParts'
import { ThreadsRail } from './ThreadsRail'
import { useThreadPages } from './useThreadPages'

// Where the list opens: on what waits for the person, or on the place that makes sense right now.
export type ChatsFilter = 'all' | 'needs'

const isAutomated = (entry: SessionHistoryEntry) => isAutomatedSource(entry.source)

type AgentChatsListProps = {
    agentId: string
    agentName: string
    activeSessionId: string | null
    initialFilter: ChatsFilter
    onSelect: (sessionId: string, title: string) => void
    onRename: (sessionId: string, title: string) => Promise<boolean>
    // Archived or deleted: its tab closes.
    onThreadGone: (sessionId: string) => void
    onCreateNew: () => void
    onClose: () => void
    // The Chief of Staff's General, on top of its chats, and how its list is named.
    pinned?: ReactNode
    labels?: ThreadsLabels
}

/**
 * The coworker's threads, sorted into places: what waits on the person, the chats, what another
 * coworker opened, and one place per routine. Each place reads its own newest threads, then the
 * older ones as the list scrolls. A request is a thread like any other, only marked, and opening it
 * leads back into it. A coworker's General is not listed: it has its own tab, always there. The
 * Chief of Staff's has none, so it comes pinned on top of the chats.
 */
export function AgentChatsList({ agentId, agentName, activeSessionId, initialFilter, onSelect, onRename, onThreadGone, onCreateNew, onClose, pinned, labels }: AgentChatsListProps) {
    const t = useTranslations('agent.agentChatsList')
    const tErrors = useTranslations('errors')
    const locale = useLocale()
    const [adopting, setAdopting] = useState<string | null>(null)
    const attention = useAttentionSessions(agentId)
    const markSessionsHandled = useBoardStore(s => s.markSessionsHandled)
    // What runs right now comes from the live statuses, not from the history.
    const sessions = useAgentLiveSessions(agentId)
    const unseenIds = useCountedUnseenSessionIds(agentId)

    const [place, setPlace] = useState<ThreadPlace>(initialFilter === 'needs' || attention.length > 0 ? 'needs' : 'chats')
    const [query, setQuery] = useState('')
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const searched = query.trim()
    const pages = useThreadPages(agentId, searched ? { filter: 'all', options: { query: searched } } : requestOfPlace(place), scrollRef)
    const { sentinelRef } = pages

    const [places, setPlaces] = useState<ThreadPlaces | null>(null)
    useEffect(() => {
        let alive = true
        listAgentThreadPlacesAction(agentId).then(read => alive && setPlaces(read))
        return () => {
            alive = false
        }
    }, [agentId])

    // The archived ones fold at the bottom of Chats, read once when the list opens.
    const [archivedPage, setArchivedPage] = useState<{ entries: SessionHistoryEntry[]; total: number }>({ entries: [], total: 0 })
    useEffect(() => {
        let alive = true
        listArchivedAgentSessionsAction(agentId).then(page => alive && setArchivedPage(page))
        return () => {
            alive = false
        }
    }, [agentId])

    const runningIds = useMemo(() => new Set(sessions.filter(s => s.status === 'working').map(s => s.id)), [sessions])
    const adopt = (entry: SessionHistoryEntry) => adoptEngineSessionAction(agentId, entry.engineSessionId, entry.title)
    const threads = useThreadArchive({ live: pages.entries ?? [], archived: archivedPage.entries, archivedTotal: archivedPage.total, resolveId: adopt, onGone: onThreadGone })
    const searchedIds = useMemo(() => new Set((pages.entries ?? []).map(entry => entry.engineSessionId)), [pages.entries])
    // A thread restored from Archived goes back to its own place, and a search keeps what it found. One
    // waiting on the person stays in its place too: Needs you is a shortcut to it, not where it lives.
    const listed = pages.entries && threads.live.filter(entry => entry.kind !== 'general' && (searched ? searchedIds.has(entry.engineSessionId) : inPlace(entry, place)))
    const inboxItems = attention.filter(item => !threads.isGone(item.engineSessionId ?? item.id)).map(item => ({ ...item, agentName }))
    // A thread waiting on the person, a failed one first among them, is archived like any other.
    const inboxActions = (sessionId: string) => {
        const item = attention.find(candidate => candidate.id === sessionId)
        if (!item) return null
        const known = pages.entries?.find(entry => entry.id === sessionId)
        const entry: SessionHistoryEntry = known ?? { id: item.id, agentId, engineSessionId: item.engineSessionId ?? item.id, title: item.title, status: item.status, updatedAt: item.updatedAt ?? new Date().toISOString(), source: 'dashboard', originAgentId: null, originAgentName: null, automationName: null, outcome: null, kind: 'thread', createdAt: item.updatedAt ?? new Date().toISOString(), firstMessage: null, archivedAt: null }
        return threads.actionsFor(entry)
    }
    // The server's count, unless the place shown is all loaded: then what the list holds, archives made here included.
    const countOf = (of: ThreadPlace, counted: number | undefined) => (!searched && place === of && pages.complete && listed ? listed.length : (counted ?? null))

    const open = async (entry: SessionHistoryEntry) => {
        if (entry.id) {
            onSelect(entry.id, entry.title)
            return
        }
        // A conversation another coworker started lives on the engine only until someone opens it.
        setAdopting(entry.engineSessionId)
        try {
            onSelect(await adoptEngineSessionAction(agentId, entry.engineSessionId, entry.title), entry.title)
        } catch {
            notify.error(tErrors('generic'))
        } finally {
            setAdopting(null)
        }
    }

    // The history is not read again while the list is open: the new title is written into it.
    const rename = useSessionRename(async (engineSessionId, title) => {
        const entry = [...(pages.entries ?? []), ...archivedPage.entries].find(candidate => candidate.engineSessionId === engineSessionId)
        if (!entry) return false
        // Like opening it: a conversation that lives on the engine only gets its row first.
        const sessionId = entry.id ?? (await adoptEngineSessionAction(agentId, engineSessionId, entry.title))
        if (!(await onRename(sessionId, title))) return false
        const renamed = (candidate: SessionHistoryEntry) => (candidate.engineSessionId === engineSessionId ? { ...candidate, id: sessionId, title } : candidate)
        pages.update(entries => entries.map(renamed))
        setArchivedPage(page => ({ ...page, entries: page.entries.map(renamed) }))
        return true
    })

    const rowOf = (entry: SessionHistoryEntry) => (
        <ChatListRow
            key={entry.engineSessionId}
            entry={entry}
            active={!!entry.id && entry.id === activeSessionId}
            running={!!entry.id && runningIds.has(entry.id)}
            unseen={!!entry.id && unseenIds.has(entry.id)}
            adopting={adopting === entry.engineSessionId}
            onOpen={() => void open(entry)}
            rename={rename}
            actions={threads.actionsFor(entry)}
        />
    )
    const byDay = (entries: SessionHistoryEntry[]) =>
        groupByDay(entries, locale).map(({ day, entries: ofDay }) => (
            <div key={day} className="pb-1">
                <p className="px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">{day}</p>
                {ofDay.map(rowOf)}
            </div>
        ))

    return (
        <div className="relative flex min-h-0 flex-col">
            <ThreadsRail
                place={place}
                onPlaceChange={setPlace}
                needs={inboxItems.map(item => (
                    <InboxThreadActions key={item.id} value={inboxActions}>
                        <InboxRow item={item} onOpen={() => onSelect(item.id, item.title)} onMarkRead={() => markSessionsHandled([item.id])} Menu={InboxThreadMenu} />
                    </InboxThreadActions>
                ))}
                needsCount={inboxItems.length}
                markAllRead={
                    <ConfirmDialog
                        title={t('markAllRead.title')}
                        description={t('markAllRead.description', { count: attention.length })}
                        confirmLabel={t('markAllRead.confirm')}
                        confirmVariant="default"
                        onConfirm={() => markSessionsHandled(attention.map(item => item.id))}
                    >
                        <Button size="xs" variant="ghost" className="h-6 text-muted-foreground">
                            <CheckCheckIcon className="size-3.5" />
                            {t('markAllRead.confirm')}
                        </Button>
                    </ConfirmDialog>
                }
                chatsCount={countOf('chats', places?.chats)}
                fromCoworkersCount={countOf('coworkers', places?.fromCoworkers)}
                routines={places?.routines ?? []}
                listed={listed}
                archived={
                    <ArchivedThreads count={threads.archivedCount}>
                        {threads.archived.map(entry => (
                            <ChatListRow key={entry.engineSessionId} entry={entry} active={false} running={false} adopting={false} onOpen={() => void open(entry)} rename={rename} actions={threads.actionsFor(entry)} />
                        ))}
                    </ArchivedThreads>
                }
                byDay={byDay}
                skeleton={<ChatsSkeleton />}
                loadMore={
                    pages.hasOlder &&
                    (pages.failed ? (
                        <Button variant="ghost" size="sm" className="mx-auto my-1 flex h-auto whitespace-normal text-center text-xs text-muted-foreground" onClick={pages.retry}>
                            {t('loadOlderFailed')}
                        </Button>
                    ) : (
                        <div ref={sentinelRef} className="min-h-px">
                            {pages.loadingOlder && <ChatsSkeleton rows={2} />}
                        </div>
                    ))
                }
                query={query}
                onQueryChange={setQuery}
                scrollRef={scrollRef}
                onCreateNew={onCreateNew}
                onClose={onClose}
                pinned={pinned}
                labels={labels}
            />
            {threads.dialogs}
        </div>
    )
}

// `history` arrives most recent first, so the days come out in order too.
function groupByDay(entries: SessionHistoryEntry[], locale?: string) {
    const now = new Date()
    const days: { day: string; entries: SessionHistoryEntry[] }[] = []
    for (const entry of entries) {
        const day = messageDayLabel(entry.updatedAt, locale, now)
        const last = days.at(-1)
        if (last?.day === day) last.entries.push(entry)
        else days.push({ day, entries: [entry] })
    }
    return days
}

// `unseen`: a run finished in it that the reader has not opened, one of those its coworker's number counts.
type ChatRowProps = { entry: SessionHistoryEntry; active: boolean; running: boolean; unseen?: boolean; adopting: boolean; onOpen: () => void }

/**
 * A row of the list with what can be done to it. The row is one button from edge to edge, so its
 * buttons sit beside it, over the time, rather than inside it: Archive in one click, and the menu.
 * Renaming turns the row into a field. An archived row offers Restore and Delete only.
 */
export function ChatListRow({ rename, actions, ...row }: ChatRowProps & { rename: SessionRename; actions?: ThreadRowActions }) {
    const t = useTranslations('agent.agentChatsList')
    const tRename = useTranslations('agent.sessionRename')
    const { entry, running } = row
    const archived = !!entry.archivedAt
    const renaming = rename.rename?.id === entry.engineSessionId ? rename.rename : null
    if (renaming) {
        return <ChatRowRenameField title={entry.title} status={renaming.status} focus={renaming.focus} onSubmit={title => void rename.submit(entry.engineSessionId, title)} onCancel={rename.cancel} />
    }
    const archiveLabel = running ? t('stopAndArchive') : t('archive')
    return (
        <div className={cn('group/row relative', archived || !actions ? '[@media(hover:none)]:pe-8' : '[@media(hover:none)]:pe-16 [&:focus-within>button>span:last-child]:invisible [&:hover>button>span:last-child]:invisible')}>
            <ChatRow {...row} />
            <div className="absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center [@media(hover:none)]:end-0">
                {actions && !archived && (
                    <TooltipLabeled label={archiveLabel} side="top">
                        <Button
                            aria-label={t('archiveFor', { title: entry.title })}
                            variant="ghost"
                            size="icon-sm"
                            onClick={actions.onArchive}
                            className="bg-background opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:bg-transparent [@media(hover:none)]:opacity-100"
                        >
                            <ArchiveIcon className="size-4" />
                        </Button>
                    </TooltipLabeled>
                )}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            aria-label={t('moreFor', { title: entry.title })}
                            variant="ghost"
                            size="icon-sm"
                            className="bg-background opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:bg-transparent [@media(hover:none)]:opacity-100"
                        >
                            <EllipsisIcon className="size-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto">
                        {actions && archived ? (
                            <DropdownMenuItem onSelect={actions.onRestore}>
                                <InboxIcon />
                                {t('restore')}
                            </DropdownMenuItem>
                        ) : (
                            <>
                                <DropdownMenuItem onSelect={() => rename.start(entry.engineSessionId)}>
                                    <PencilIcon />
                                    {tRename('rename')}
                                </DropdownMenuItem>
                                {actions && (
                                    <DropdownMenuItem onSelect={actions.onArchive}>
                                        <ArchiveIcon />
                                        {archiveLabel}
                                    </DropdownMenuItem>
                                )}
                            </>
                        )}
                        {actions && (
                            <>
                                <DropdownMenuSeparator />
                                <TooltipDisabledReason reason={actions.deleteLockedReason} side="left" className="flex w-full">
                                    <DropdownMenuItem variant="destructive" disabled={!!actions.deleteLockedReason} onSelect={actions.onDelete} className="w-full">
                                        <Trash2Icon />
                                        {t('delete')}
                                    </DropdownMenuItem>
                                </TooltipDisabledReason>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </div>
    )
}

function ChatRow({ entry, active, running, unseen = false, adopting, onOpen }: ChatRowProps) {
    const t = useTranslations('agent.agentChatsList')
    const locale = useLocale()
    const SourceIcon = entry.source === 'trigger' ? WebhookIcon : CalendarClock
    // A run titled before the hub retitled them, or by an engine that sends no final answer, is still
    // named after its routine: the routine line would only repeat it.
    const routine = isAutomated(entry) && entry.automationName && entry.automationName !== entry.title ? entry.automationName : null
    return (
        <button
            type="button"
            disabled={adopting}
            onClick={onOpen}
            className={cn('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start transition-colors disabled:opacity-50', active ? 'bg-muted/60' : 'hover:bg-muted/40')}
        >
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                    {isAutomated(entry) && !routine && <SourceIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
                    {entry.fromSlack && <SlackIcon label={t('fromSlack')} className="size-3.5 shrink-0 text-muted-foreground" />}
                    <span className={cn('truncate text-sm', unseen ? 'font-semibold' : 'font-medium', entry.outcome === 'failed' && 'text-destructive', entry.outcome === 'nothing' && 'text-muted-foreground')}>{entry.title}</span>
                    {running && (
                        <Badge size="xs" tone="green" glow={false}>
                            {t('running')}
                        </Badge>
                    )}
                </span>
                {routine && (
                    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                        <SourceIcon aria-hidden className="size-3 shrink-0" />
                        <span className="truncate">{routine}</span>
                    </span>
                )}
                {entry.originAgentName && <span className="truncate text-xs text-muted-foreground">{t('startedBy', { name: entry.originAgentName })}</span>}
            </span>
            {adopting ? (
                <LoaderIcon className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            ) : (
                <span className={cn('flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums', unseen ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                    {unseen && <StatusDot tone="brand" label={t('notOpened')} />}
                    {messageTime(entry.updatedAt, locale)}
                </span>
            )}
        </button>
    )
}

const SKELETON_WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-3/5']

function ChatsSkeleton({ rows = SKELETON_WIDTHS.length }: { rows?: number }) {
    return (
        <>
            {SKELETON_WIDTHS.slice(0, rows).map((width, i) => (
                <div key={i} className="flex items-center gap-2.5 px-2.5 py-2.5">
                    <Skeleton className={cn('h-3.5', width)} />
                    <Skeleton className="ms-auto h-3 w-6 shrink-0" />
                </div>
            ))}
        </>
    )
}
