'use client'

import { formatNumber, shortRelativeTime } from '@rerun/i18n/format'
import { coworkerLine, type MachineTransition } from '@rerun/contracts'
import { useCoworkerPortraits } from '@rerun/ui/inbox'
import { AgentBuddy, type BuddyMood } from '@rerun/ui/iso-grid'
import { StatusDot } from '@rerun/ui/primitives'
import { useLocale, useTranslations } from 'next-intl'
import type { ReactNode } from 'react'

import { CONTEXT_KIT, CoworkerMenuItems, DROPDOWN_KIT, type CoworkerMenuActions } from '@/components/agent/CoworkerMenuItems'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { IsoAgent } from '@/lib/board/types'
import { EllipsisIcon, MessageCircleQuestionIcon, TriangleAlertIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import type { CoworkerPreview } from '@/stores/coworker-previews.store'

type CoworkerTileProps = {
    agent: IsoAgent
    preview: CoworkerPreview | undefined
    // The person reading: their own last message reads "You: …".
    viewerId: string | null
    selected: boolean
    // A run finished that nobody has opened yet.
    unseen: boolean
    // How many runs finished unopened.
    unseenCount?: number
    onOpen: () => void
    actions: CoworkerMenuActions
    // `large`: the phone's list, at the sizes of the iOS and Android app.
    size?: 'compact' | 'large'
    // Who it is, when its kind is not drawn as a buddy (the Chief of Staff's orb), at the tile's size.
    avatar?: (size: number) => ReactNode
    // The workspace's machine is away: every coworker sleeps, and the line says why.
    machine?: MachineTransition | null
}

type TileState = 'working' | 'waiting' | 'error' | 'done' | 'asleep' | 'paused' | 'rest'

function tileState(status: IsoAgent['status'], paused: boolean, unseen: boolean): TileState {
    if (status === 'waiting_human' && !paused) return 'waiting'
    if (status === 'error' && !paused) return 'error'
    if (status === 'working' && !paused) return 'working'
    if (unseen) return 'done'
    if (paused) return 'paused'
    return status === 'offline' ? 'asleep' : 'rest'
}

// In a white label workspace the ring of a coworker's picture says what it is doing, as its card does.
const RING_OF: Partial<Record<TileState, BuddyMood>> = { working: 'working', waiting: 'waiting', error: 'error', asleep: 'asleep', paused: 'asleep' }

function needsYou(state: TileState): boolean {
    return state === 'waiting' || state === 'done' || state === 'error'
}

/** One coworker in the Simple view's list: its buddy with a mark on its corner for where it stands, its name, when it last spoke, and one line that says it in words. */
export function CoworkerTile({ agent, preview, viewerId, selected, unseen, unseenCount = unseen ? 1 : 0, onOpen, actions, size = 'compact', avatar, machine = null }: CoworkerTileProps) {
    const t = useTranslations('workspaceView')
    const tMachine = useTranslations('layout.machineState.tile')
    const locale = useLocale()
    const paused = !!agent.disabledAt
    const state = machine ? 'asleep' : tileState(agent.status, paused, unseenCount > 0)
    const lastMessage = preview?.lastMessage ? { text: preview.lastMessage.text, mine: preview.lastMessage.from === 'user' && preview.lastMessage.authorId === viewerId } : null
    const latest = preview ? { ...preview, lastMessage } : null
    const atRest = coworkerLine({ status: 'idle', paused: false, description: agent.description, latest }, t)
    const stated = coworkerLine({ status: agent.status, paused, description: agent.description, latest }, t)
    const detail = preview?.title?.trim() || atRest.text
    const large = size === 'large'

    const lineText = machine ? tMachine(machine) : state === 'waiting' ? (detail ? t('state.waitingOn', { detail }) : t('state.waiting')) : state === 'done' ? (atRest.text ? t('state.doneWith', { message: atRest.text }) : t('state.done')) : state === 'rest' ? atRest.text : stated.text
    const lineTone = state === 'waiting' ? 'text-attention' : state === 'error' ? 'text-destructive' : state === 'done' ? 'text-foreground' : 'text-muted-foreground'
    const bold = needsYou(state)
    const whiteLabel = useCoworkerPortraits() !== null
    const avatarSize = large ? 48 : 36

    return (
        <TileMenu agent={agent} actions={actions}>
            <div className={cn('group relative flex items-center rounded-lg transition-colors', selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60')}>
                <button type="button" onClick={onOpen} aria-current={selected ? 'true' : undefined} className={cn('flex min-w-0 flex-1 items-center text-start', large ? 'gap-4 py-[17px] pe-12 ps-5' : 'gap-3 py-2.5 pe-1 ps-2')}>
                    <span className="relative flex shrink-0 items-center justify-center" style={{ width: avatarSize, height: avatarSize }}>
                        {avatar ? avatar(avatarSize) : <AgentBuddy agentId={agent.id} mood={whiteLabel ? (RING_OF[state] ?? 'idle') : paused || state === 'asleep' ? 'asleep' : 'idle'} size={avatarSize} animated={!whiteLabel} facing="right" />}
                        <AvatarMark state={state} count={unseenCount} locale={locale} />
                    </span>
                    <span className={cn('min-w-0 flex-1', large && 'space-y-1')}>
                        <span className="flex items-baseline gap-2">
                            <span className={cn('min-w-0 flex-1 truncate', large ? 'text-[17px] leading-[22px]' : 'text-[15px] leading-5', bold ? 'font-semibold' : 'font-medium')}>{agent.name}</span>
                            {preview && <span className={cn('shrink-0 tabular-nums group-hover:invisible group-focus-within:invisible', large ? 'text-[15px] text-muted-foreground/60' : 'text-[11px] text-muted-foreground [@media(hover:none)]:invisible', bold && 'font-medium text-foreground')}>{shortRelativeTime(preview.updatedAt, locale)}</span>}
                        </span>
                        <span className={cn('block truncate', lineTone, large ? 'text-[15px] leading-5' : 'text-[13px] leading-[18px]')}>{lineText || '\u00a0'}</span>
                    </span>
                </button>
                <TileMoreMenu agent={agent} actions={actions} large={large} />
            </div>
        </TileMenu>
    )
}

const MAX_COUNT = 99

// On the buddy's corner. The line under the name says the same in words, so a screen reader skips it.
function AvatarMark({ state, count, locale }: { state: TileState; count: number; locale: string }) {
    const ring = 'absolute -end-1 -bottom-1 flex items-center justify-center rounded-full ring-2 ring-background'
    if (state === 'working')
        return (
            <span className={cn(ring, 'size-4 bg-background')}>
                <StatusDot tone="success" pulse />
            </span>
        )
    if (state === 'waiting')
        return (
            <span className={cn(ring, 'size-4 bg-attention text-white')}>
                <MessageCircleQuestionIcon aria-hidden className="size-2.5" />
            </span>
        )
    if (state === 'error')
        return (
            <span className={cn(ring, 'size-4 bg-destructive text-white')}>
                <TriangleAlertIcon aria-hidden className="size-2.5" />
            </span>
        )
    if (state === 'done')
        return (
            <span aria-hidden className={cn(ring, 'h-4 min-w-4 bg-brand px-1 text-[10px] leading-none font-semibold text-white tabular-nums')}>
                {count > MAX_COUNT ? `${formatNumber(MAX_COUNT, locale)}+` : formatNumber(count, locale)}
            </span>
        )
    return null
}

function TileMenu({ agent, actions, children }: { agent: IsoAgent; actions: CoworkerMenuActions; children: ReactNode }) {
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
            <ContextMenuContent>
                <CoworkerMenuItems agent={agent} actions={actions} kit={CONTEXT_KIT} />
            </ContextMenuContent>
        </ContextMenu>
    )
}

// Where the time sits, on hover or focus: the same actions as a right click, for a mouse that does not
// know about it and for a touch screen, where it is always there.
function TileMoreMenu({ agent, actions, large }: { agent: IsoAgent; actions: CoworkerMenuActions; large: boolean }) {
    const t = useTranslations('workspaceView.tile')
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('more', { name: agent.name })}
                    className={cn('absolute opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100', large ? 'top-1/2 end-3 size-8 -translate-y-1/2' : 'top-2 end-1.5 size-6')}
                >
                    <EllipsisIcon className="size-3.5" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="right" className="w-auto">
                <CoworkerMenuItems agent={agent} actions={actions} kit={DROPDOWN_KIT} />
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
