'use client'

import { InputGroup, InputGroupAddon, InputGroupInput } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import type { ReactNode, RefObject } from 'react'

import type { ThreadRoutine } from '@rerun/contracts'
import type { SessionHistoryEntry } from '@rerun/contracts'
import { SearchIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import type { ThreadPlace } from './thread-groups'

export type ThreadsBodyProps = {
    place: ThreadPlace
    onPlaceChange: (place: ThreadPlace) => void
    needs: ReactNode
    needsCount: number
    markAllRead: ReactNode
    // Null until the server has counted them.
    chatsCount: number | null
    fromCoworkersCount: number | null
    routines: ThreadRoutine[]
    // The threads of the place shown, or of the search; null while they load.
    listed: SessionHistoryEntry[] | null
    archived: ReactNode
    byDay: (entries: SessionHistoryEntry[]) => ReactNode
    skeleton: ReactNode
    loadMore: ReactNode
    query: string
    onQueryChange: (query: string) => void
    scrollRef: RefObject<HTMLDivElement | null>
    onCreateNew: () => void
    onClose: () => void
    // Above the chats, out of a search: the Chief of Staff's General, which has no tab of its own.
    pinned?: ReactNode
    labels?: ThreadsLabels
}

export type ThreadsLabels = { title: string; create: string }

export function ThreadsSearch({ query, onQueryChange, autoFocus, className, onDismiss }: { query: string; onQueryChange: (query: string) => void; autoFocus?: boolean; className?: string; onDismiss?: () => void }) {
    const t = useTranslations('agent.agentChatsList')
    return (
        <InputGroup className={cn('h-8', className)}>
            <InputGroupAddon>
                <SearchIcon className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
                autoFocus={autoFocus}
                value={query}
                onChange={event => onQueryChange(event.target.value)}
                // Left empty, the field gives its place back to the title.
                onBlur={() => !query && onDismiss?.()}
                onKeyDown={event => {
                    if (event.key !== 'Escape' || !onDismiss) return
                    event.stopPropagation()
                    onQueryChange('')
                    onDismiss()
                }}
                placeholder={t('search')}
                aria-label={t('search')}
                className="text-xs"
            />
        </InputGroup>
    )
}

export function EmptyLine({ children }: { children: ReactNode }) {
    return <p className="px-3 py-6 text-center text-xs text-muted-foreground">{children}</p>
}
