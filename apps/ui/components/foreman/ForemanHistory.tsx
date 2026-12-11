'use client'

import { FOREMAN_AGENT_ID, type SessionStatus } from '@rerun/contracts'
import { StatusDot } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { toast as notify } from 'sonner'

import { clearGeneralConversationAction, renameSessionAction } from '@/app/api/_actions/session.actions'
import { AgentChatsList } from '@/components/agent/sheet/AgentChatsList'
import { useConversationsDeletable } from '@/components/agent/sheet/ThreadArchive'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TooltipDisabledReason, TooltipLabeled } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { useForemanName } from '@/hooks/useForemanName'
import { useCountedUnseenSessionIds } from '@/hooks/useUnseenGroups'
import { EllipsisIcon, HistoryIcon, MessageCircle, MessagesSquare, Trash2Icon } from '@/lib/icons'
import { isTypingTarget } from '@/lib/typing-target'
import { cn } from '@/lib/utils'

type ForemanHistoryProps = {
    open: boolean
    onOpenChange: (open: boolean) => void
    // A thread waits on the person: the button's dot.
    waiting: boolean
    /** The conversation on screen, null on General. */
    activeThreadId: string | null
    onOpenGeneral: () => void
    onOpenThread: (sessionId: string) => void
    onNewTask: () => void
    /** Archived or deleted: its tab closes, and the column goes back to General if it was on screen. */
    onThreadGone: (sessionId: string) => void
    /** A thread renamed or General cleared: the column's list is read again. */
    onChanged: () => void
    /** This person's General once they spoke in it, null before: only then is there something to clear. */
    general: { id: string; status: SessionStatus } | null
    /** General is answering on screen: clearing it would cut the answer. */
    generalBusy: boolean
    /** General was cleared: the column opens on an empty one. */
    onGeneralCleared: () => void
    /** At the start of the bar over the chat, where a coworker keeps its conversations: their button, and the list opens under it. */
    inBar?: boolean
}

/** Every conversation with the Chief of Staff, under its button in the header: a coworker's list of threads, General pinned on top of its chats. */
export function ForemanHistory({ open, onOpenChange, waiting, activeThreadId, onOpenGeneral, onOpenThread, onNewTask, onThreadGone, onChanged, general, generalBusy, onGeneralCleared, inBar = false }: ForemanHistoryProps) {
    const t = useTranslations('foreman.history')
    const tHeader = useTranslations('foreman.header')
    const tView = useTranslations('workspaceView.foreman')
    const foremanName = useForemanName()
    const close = () => onOpenChange(false)
    const pick = (action: () => void) => () => {
        action()
        close()
    }

    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <TooltipLabeled label={tHeader('conversations')} side="bottom">
                <PopoverTrigger asChild>
                    {inBar ? (
                        <Button variant="ghost" size="icon-sm" aria-label={tHeader('conversations')} className={cn(open && 'bg-accent')}>
                            <span className="relative flex">
                                <MessageCircle className="size-4" />
                                {waiting && <span aria-hidden className="absolute -top-1 -end-1 size-2 rounded-full bg-destructive ring-2 ring-background" />}
                            </span>
                        </Button>
                    ) : (
                        <Button variant="ghost" size="icon-sm" aria-label={tHeader('conversations')} className="relative">
                            <HistoryIcon className="size-3.5" />
                            {waiting && <span aria-hidden className="absolute top-1 end-1 size-1.5 rounded-full bg-warning" />}
                        </Button>
                    )}
                </PopoverTrigger>
            </TooltipLabeled>
            {/* A React child of the header, whose pointer down drags the column and resizes its sheet: a press in the list stops here.
                As a coworker's: a menu item or a dialog hands the focus back to the list, only a click outside or Escape closes it. */}
            <PopoverContent
                align="end"
                onPointerDown={event => event.stopPropagation()}
                onFocusOutside={event => event.preventDefault()}
                onEscapeKeyDown={event => isTypingTarget(event.target) && event.preventDefault()}
                className="max-h-[min(36rem,var(--radix-popover-content-available-height))] w-[min(620px,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
            >
                <AgentChatsList
                    agentId={FOREMAN_AGENT_ID}
                    agentName={tView('name', foremanName)}
                    activeSessionId={activeThreadId}
                    initialFilter="all"
                    onSelect={sessionId => pick(() => onOpenThread(sessionId))()}
                    onRename={async (sessionId, title) => {
                        const renamed = await renameSessionAction(sessionId, title)
                        if (renamed) onChanged()
                        return renamed
                    }}
                    onThreadGone={onThreadGone}
                    onCreateNew={pick(onNewTask)}
                    onClose={close}
                    labels={{ title: t('title'), create: tHeader('newConversation') }}
                    pinned={<GeneralRow active={activeThreadId === null} general={general} busy={generalBusy} onOpen={pick(onOpenGeneral)} onCleared={onGeneralCleared} onChanged={onChanged} />}
                />
            </PopoverContent>
        </Popover>
    )
}

type GeneralRowProps = { active: boolean; general: ForemanHistoryProps['general']; busy: boolean; onOpen: () => void; onCleared: () => void; onChanged: () => void }

// General, on top of the chats, with what can be done to it: clear it.
function GeneralRow({ active, general, busy, onOpen, onCleared, onChanged }: GeneralRowProps) {
    const t = useTranslations('foreman.history')
    const tThreads = useTranslations('foreman.threads')
    const tList = useTranslations('agent.agentChatsList')
    const errorText = useErrorText()
    const foremanName = useForemanName()
    const deletable = useConversationsDeletable()
    const unseen = useCountedUnseenSessionIds(FOREMAN_AGENT_ID).has(general?.id ?? '')
    const [confirming, setConfirming] = useState(false)
    const [clearing, setClearing] = useState(false)
    const lockedReason = !general ? t('clearEmpty') : busy || general.status === 'working' ? t('clearBusy') : !deletable ? t('clearOutdated') : undefined

    const clear = async () => {
        if (!general) return
        setClearing(true)
        try {
            const result = await clearGeneralConversationAction(general.id).catch(() => ({ ok: false as const, error: '' }))
            if (!result.ok) return void notify.error(errorText(result))
            notify(t('cleared'))
            onCleared()
            onChanged()
        } finally {
            setClearing(false)
            setConfirming(false)
        }
    }

    return (
        <div className="group/row relative [@media(hover:none)]:pe-8">
            <button type="button" onClick={onOpen} className={cn('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-sm transition-colors', unseen ? 'font-semibold' : 'font-medium', active ? 'bg-muted/60' : 'hover:bg-muted/40')}>
                <MessagesSquare className="size-3.5 text-brand-text" />
                {tThreads('general')}
                {unseen && <StatusDot tone="brand" label={tList('notOpened')} />}
            </button>
            <div className="absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center [@media(hover:none)]:end-0">
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            aria-label={t('moreForGeneral')}
                            variant="ghost"
                            size="icon-sm"
                            className="bg-background opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:bg-transparent [@media(hover:none)]:opacity-100"
                        >
                            <EllipsisIcon className="size-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto">
                        <TooltipDisabledReason reason={lockedReason} side="left" className="flex w-full">
                            <DropdownMenuItem variant="destructive" disabled={!!lockedReason} onSelect={() => setConfirming(true)} className="w-full">
                                <Trash2Icon />
                                {t('clear')}
                            </DropdownMenuItem>
                        </TooltipDisabledReason>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            <ConfirmDialog
                open={confirming}
                onOpenChange={next => !next && !clearing && setConfirming(false)}
                title={t('clearConfirm.title')}
                description={t('clearConfirm.description', foremanName)}
                confirmLabel={t('clearConfirm.confirm')}
                pending={clearing}
                onConfirm={event => {
                    event.preventDefault()
                    void clear()
                }}
            />
        </div>
    )
}
