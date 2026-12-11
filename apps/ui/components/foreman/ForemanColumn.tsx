'use client'

import { type PointerEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FOREMAN_AGENT_ID, type TableCard } from '@rerun/contracts'
import { cancelSubRunAction } from '@/app/api/_actions/agent.actions'
import type { ChatComposerHandle } from '@/components/chat/ChatComposer'
import { useMessageActions } from '@/components/chat/message-actions/useMessageActions'
import { MessageFeedbackDialog } from '@/components/chat/MessageFeedbackDialog'
import { SkillProposalDock } from '@/components/chat/SkillProposalDock'
import { ForemanChatLayer, type ForemanChatLayerHandle } from '@/components/foreman/ForemanChatLayer'
import { ForemanHeader } from '@/components/foreman/ForemanHeader'
import { ForemanHistory } from '@/components/foreman/ForemanHistory'
import { Orb } from '@/components/foreman/Orb'
import { ForemanTopBar } from '@/components/foreman/ForemanTopBar'
import { useForemanTabs } from '@/components/foreman/useForemanTabs'
import { ResumeChatPill } from '@/components/agent/sheet/ResumeChatPill'
import { ForemanCard } from '@/components/foreman/ForemanCard'
import { ForemanDetails } from '@/components/foreman/ForemanDetails'
import { DetailsColumn } from '@/components/workspace-view/DetailsColumn'
import { DetailsToggle } from '@/components/workspace-view/DetailsToggle'
import { useDetailsColumn, useDetailsOpen } from '@/components/workspace-view/useDetailsOpen'
import { ForemanComposerSlot } from '@/components/foreman/ForemanComposerSlot'
import { ForemanDockResizeHandle } from '@/components/foreman/ForemanDockResizeHandle'
import { ForemanResizeHandle } from '@/components/foreman/ForemanResizeHandle'
import { ForemanRoutines } from '@/components/foreman/ForemanRoutines'
import { useForemanGeneralWindow, useForemanThreadOnScreen, useForemanThreads } from '@/components/foreman/useForemanThreads'
import { threadStateOf } from '@/components/agent/sheet/ThreadBranch'
import { FLOAT_CORNER_CLASSES, FLOAT_SIZE_CLASSES, floatSizeStyle } from '@/components/foreman/placement-classes'
import { useForemanDrag } from '@/components/foreman/useForemanDrag'
import { useForemanChat } from '@/components/foreman/useForemanChat'
import { useForemanDockFeed } from '@/components/foreman/useForemanDockFeed'
import { useForemanSurface } from '@/components/foreman/useForemanSurface'
import { useForemanSheetHeight } from '@/components/foreman/useForemanSheetHeight'
import { useForemanSheetResize } from '@/components/foreman/useForemanSheetResize'
import { useForemanFiles } from '@/components/foreman/useForemanFiles'
import { useBoardCoverWhileMoving } from '@/components/foreman/useBoardCoverWhileMoving'
import { PanelSteps } from '@/components/ui/panel-steps'
import { useMessageFeedback } from '@/hooks/useMessageFeedback'
import { useSkillProposals } from '@/hooks/useSkillProposals'
import { useQueuedMessage } from '@/hooks/useQueuedMessage'
import { useQueuedFlush } from '@/hooks/useQueuedFlush'
import { classifyChatError, unwrapChatError } from '@/lib/chat-error'
import { cn } from '@/lib/utils'
import type { MessageAction } from '@/lib/chat/message-actions'
import { mergeQueued, shouldFlush, shouldKeepQueue } from '@/lib/chat/queued-message'
import { KICKOFF_MARKER } from '@/lib/foreman/kickoff-marker'
import { keepsComposer } from '@/lib/foreman/pending-widget'
import { type ForemanPlacement, dockedForemanSide } from '@/lib/foreman-layout'
import { browserPermission } from '@/lib/notifications/browser'
import { useHoldAppBoot } from '@/stores/app-boot.store'
import { useBoardStore } from '@/stores/board.store'
import { selectForemanInThread, showForemanCardScreen, useForemanStore } from '@/stores/foreman.store'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'
import { useNotificationsStore } from '@/stores/notifications.store'
import { useSimpleDetailsStore } from '@/stores/simple-details.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { useForemanName } from '@/hooks/useForemanName'
import { useSessionLimitPause } from '@/hooks/useSessionLimitPause'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

const FOREMAN_MESSAGE_ACTIONS = ['copy', 'delete'] as const satisfies readonly MessageAction[]
const NO_REPLAY = () => {}

// `open` is `null` until the preference is settled, during hydration: the grid track opens anyway
// (the desktop default), but the panel stays out of the tab order, in case the screen is a phone:
// there the layer is translated out of view.
// `pinned`: in the Simple view's middle, where it is neither dragged, nor floated, nor resized.
export function ForemanColumn({ open, placement, pinned = false }: { open: boolean | null; placement: ForemanPlacement; pinned?: boolean }) {
    const sessionId = useForemanStore(state => state.sessionId)
    // In the Simple view's middle the routines are in the panel beside the chat, not in a tab over it.
    const onRoutines = useForemanStore(state => state.tab === 'routines') && !pinned
    const hasCard = useForemanStore(state => state.hasCard)
    // A send the engine refused because the thread still holds a run is given back: a queued message
    // goes back to waiting, it left on its own and will leave on its own again; a typed one goes back to
    // the composer the user is still looking at.
    const { messages, setMessages, readHistory, applyHistory, clearError, messageFeed, sendMessage, status, error, dismissError, stop, stopping, regenerate, retryLastTurn, answerWidget, dismissWidget, pendingWidget, restoreDone, restoredProposals, contextStats, runError, reconnecting, activeRunId, sentRunId, runLeftGoing } = useForemanChat({
        simpleView: pinned,
        onRefused: ({ text, queued: wasQueued }) => {
            if (wasQueued) enqueueMessage(text, null, { front: true })
            else composerRef.current?.restore(text)
        },
    })
    const busy = status === 'submitted' || status === 'streaming' || reconnecting
    // As on a coworker's chat: a conversation on screen reads its results, a run that finishes there too.
    const chatOnScreen = (open === true || pinned) && !onRoutines
    useEffect(() => {
        if (!chatOnScreen || !sessionId) return
        return useUnseenRunsStore.getState().view(sessionId)
    }, [chatOnScreen, sessionId])
    // Its skill proposals, as a coworker's chat reads them, once its engine keeps skills of its own.
    const skillProposals = useSkillProposals(FOREMAN_AGENT_ID, hasCard ? sessionId : null, status)
    // Like a coworker's chat, the column is handed the waiting proposals with the conversation it opens.
    const seedProposals = skillProposals.seed
    useEffect(() => {
        if (restoredProposals) seedProposals(restoredProposals.sessionId, restoredProposals.rows)
    }, [restoredProposals, seedProposals])
    // Its skills are read on its card: the tab that holds it, or the column beside the chat in the Simple view.
    const openCardSkill = useCallback(
        (slug: string) => {
            useBoardStore.setState({ agentSkillFocus: { agentId: FOREMAN_AGENT_ID, slug } })
            showForemanCardScreen('skills', pinned)
        },
        [pinned]
    )
    // A table it showed opens where a coworker's would: its own on the Data screen of its card, a
    // shared one in the workspace's knowledge base.
    const openCardTable = useCallback(
        (card: TableCard) => {
            if (card.scope === 'shared') return useWorkspaceSettingsStore.getState().openKnowledgeBase('database', card.table, card.view)
            useBoardStore.setState({ agentDataFocus: { agentId: FOREMAN_AGENT_ID, table: card.table, view: card.view } })
            showForemanCardScreen('data', pinned)
        },
        [pinned]
    )
    const { proposals, pinnedIds, pendingId: decidingProposalId, decide: decideProposal } = skillProposals
    const transcriptProposals = useMemo(() => (hasCard ? { proposals, pinnedIds, pendingId: decidingProposalId, decide: decideProposal, onOpenSkill: openCardSkill } : undefined), [hasCard, proposals, pinnedIds, decidingProposalId, decideProposal, openCardSkill])
    useHoldAppBoot(open !== false && !restoreDone)

    // One queue and one draft per conversation: what is typed in one thread stays in that thread, never
    // in the one the person moves to (RER-654). General keeps `foreman` whatever id it gets from the
    // server, which swaps the one it opened on once its first read is back.
    const inThread = useForemanStore(selectForemanInThread)
    const composerUid = inThread ? `foreman:${sessionId}` : 'foreman'
    const { queue: queuedItems, restoredIds: restoredQueuedIds, enqueue: enqueueMessage, remove: removeQueued, promote: promoteQueued, rebind: rebindQueue, clear: clearQueued, claimFlush } = useQueuedMessage(composerUid)
    const queued = queuedItems[0] ?? null
    // The queue waits behind each run a send of this tab starts while that run holds the thread, as in a
    // coworker's chat: what was queued before the run had an id, and what waited behind the one before.
    const queueLength = queuedItems.length
    useEffect(() => {
        if (sentRunId && sentRunId === activeRunId && queueLength > 0) rebindQueue(sentRunId)
    }, [sentRunId, activeRunId, queueLength, rebindQueue])
    // What was already waiting when the conversation came on screen is judged once (see below), unless
    // the user sends it now: `releasedRef` then names that queue.
    const restoredQueue = queuedItems.some(item => restoredQueuedIds.includes(item.id))
    const restoredKey = restoredQueuedIds.join(' ')
    const releasedRef = useRef<string | null>(null)
    const restoredJudgedRef = useRef<{ key: string; kept: boolean } | null>(null)
    // Each arrival judges again: switching forgets the run the thread held until it is read anew.
    useEffect(() => {
        restoredJudgedRef.current = null
        releasedRef.current = null
    }, [composerUid])
    const composerRef = useRef<ChatComposerHandle | null>(null)
    const draftId = useForemanStore(state => state.draftId)
    const threadOpenRequest = useForemanStore(state => state.threadOpenRequest)
    const blankDraft = draftId === sessionId && messages.length === 0
    // A "New conversation" nobody has written in yet is the new one: asking again lands on it.
    const startNewChat = useCallback(() => {
        if (!blankDraft) useForemanStore.getState().newChat()
        composerRef.current?.focus()
    }, [blankDraft])

    // General carries its threads as branches; a thread slides over it, and the crumb brings it back.
    const tThreads = useTranslations('foreman.threads')
    const surface = useForemanStore(state => state.surface)
    const hasThreads = surface === 'engine'
    const { threads, archived: archivedThreadEntries, general: foremanGeneral, refresh: refreshThreads } = useForemanThreads(open === true && hasThreads)
    const generalWindow = useForemanGeneralWindow(messages, messageFeed, { enabled: open === true && hasThreads, onGeneral: !inThread })
    useForemanThreadOnScreen(inThread ? sessionId : null)
    // A new id for General: its chat starts empty, and the next message opens a new one on the server.
    const startGeneralOver = useCallback(() => useForemanStore.getState().startGeneralOver(), [])
    const threadWaiting = useMemo(() => threads.some(thread => threadStateOf(thread.status) === 'needs'), [threads])
    const [historyOpen, setHistoryOpen] = useState(false)
    const openThread = useCallback((id: string) => useForemanStore.getState().openThread(id), [])
    const leaveThread = useCallback(() => useForemanStore.getState().showGeneral(), [])
    const conversations = useForemanTabs({ sessionId, inThread, draftId, blankDraft, threadOpenRequest, threads, untitled: tThreads('untitled'), hasThreads, onScreen: open === true && hasThreads && !onRoutines, onShowGeneral: leaveThread, onOpenThread: openThread })
    const { showGeneral: backToGeneral, resume, dismissResume } = conversations
    const threadGone = useCallback(
        (id: string) => {
            const index = conversations.tabs.findIndex(tab => tab.id === id)
            if (index !== -1) conversations.close(index)
            else if (inThread && sessionId === id) backToGeneral()
        },
        [conversations, inThread, sessionId, backToGeneral]
    )
    const threadOnScreen = useMemo(() => {
        if (!inThread) return null
        // An archived thread opened from the Archived section is not among the threads in use.
        const row = threads.find(thread => thread.id === sessionId) ?? archivedThreadEntries.find(entry => entry.id === sessionId)
        return { title: row?.title ?? tThreads('untitled'), status: row?.status ?? null }
    }, [inThread, threads, archivedThreadEntries, sessionId, tThreads])
    const [uploading, setUploading] = useState(false)
    // Where a coworker's chat names who it is talking to, or the thread it answers in.
    const tAgent = useTranslations('agent.agentSheetChat')
    const tView = useTranslations('workspaceView.foreman')
    const tChat = useTranslations('chat.agentChat')
    const foremanName = useForemanName()
    const tDetails = useTranslations('workspaceView.details')
    const detailsWanted = useDetailsOpen()
    const detailsShown = detailsWanted && pinned && open === true
    const details = useDetailsColumn(open === true, detailsWanted, detailsShown)
    // `restoreDone` drops again while each conversation is read: only the first restore holds the slide back.
    const [restoredOnce, setRestoredOnce] = useState(restoreDone)
    if (restoreDone && !restoredOnce) setRestoredOnce(true)
    const framedPlaceholder = pinned && threadOnScreen && threadOnScreen.title !== tThreads('untitled') ? tAgent('replyPlaceholder', { title: threadOnScreen.title }) : undefined

    const askNotificationPermission = useNotificationsStore(state => state.askPermission)
    const send = useCallback(
        (text: string) => {
            if (browserPermission() === 'default') askNotificationPermission()
            return sendMessage({ text })
        },
        [sendMessage, askNotificationPermission]
    )
    // Typed while the turn was about to resume on its own: it leaves right after, like a message
    // typed during the turn.
    const sendOrQueue = useCallback(
        (text: string) => {
            if (!send(text)) enqueueMessage(text, null)
        },
        [send, enqueueMessage]
    )
    // A draft already in the composer wins: `restore` leaves it alone and the action only focuses it.
    const prefill = useCallback((text: string) => {
        composerRef.current?.restore(text)
        composerRef.current?.focus()
    }, [])
    useForemanSurface()

    // A step of the board checklist, handed over from outside the column. It waits for the restored
    // conversation and a finished turn, then is added to it: never a new chat, which would lose
    // what the Foreman already knows and race with the restore. Outside the funnel only, the pill
    // existing only in companion.
    const pendingPrompt = useForemanStore(state => state.pendingPrompt)
    const companion = useForemanStore(state => state.funnel === 'companion')
    useEffect(() => {
        if (!pendingPrompt || !restoreDone || busy || !companion) return
        if (send(pendingPrompt)) useForemanStore.getState().clearPendingPrompt()
    }, [pendingPrompt, restoreDone, busy, companion, send])

    // The welcome page just handed over: the Chief of Staff of the engine speaks first, once. The
    // engine route spends the turn it owes, so a second tab or a reload sends nothing more.
    const greetPending = useForemanStore(state => state.greetPending)
    useEffect(() => {
        if (!greetPending || !companion || surface !== 'engine' || !restoreDone || busy || messages.length > 0) return
        if (send(KICKOFF_MARKER)) useForemanStore.getState().setGreetPending(false)
    }, [greetPending, companion, surface, restoreDone, busy, messages.length, send])

    // `stop` cancels the run on the engine too, not only the stream.
    const handleStop = useCallback(() => void stop(), [stop])

    const displayedError = runError || error ? unwrapChatError(runError ?? error?.message) : null
    const noticeError = useMemo(() => (displayedError === null ? null : { kind: classifyChatError(displayedError), message: displayedError }), [displayedError])
    const limitResumesAt = useSessionLimitPause(sessionId, noticeError?.kind === 'usage_limit', dismissError)
    const canRetry = !busy && messages.some(message => message.role === 'user')
    useForemanDockFeed({ messages, busy, open: open === true, pending: pendingWidget, failed: displayedError !== null })

    // ⌘K lands in whichever composer is on screen: this one once the column is open, the pill's
    // otherwise. A request made while the column was closed belongs to the pill and stays there.
    const focusRequest = useForemanStore(state => state.composerFocusRequest)
    const handledFocusRequest = useRef(focusRequest)
    useEffect(() => {
        if (handledFocusRequest.current === focusRequest) return
        handledFocusRequest.current = focusRequest
        if (open) composerRef.current?.focus()
    }, [focusRequest, open])

    // The orb at the head of the column is decorative: Escape and the header button are the only
    // two exits. Opening an agent only sets the column back (BoardChatSplit): it returns when its
    // sheet closes.
    useEffect(() => {
        if (!open) return
        // An Escape typed in a dialog opened on top (the account, the checkout) closes the dialog,
        // not the column it was opened from.
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]'))) return
            useForemanStore.getState().close()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [open])

    // The queued message this render already handed over (see useQueuedFlush).
    const flushingRef = useRef<string | null>(null)

    // A queue found waiting stays waiting while the run it was queued behind still holds its thread, as
    // in a coworker's chat. Otherwise that run is over: it goes back to the composer as one draft rather
    // than surfacing days later. Judged once the thread is read, when the chat knows its run.
    useEffect(() => {
        if (!open || !restoredQueue || restoredJudgedRef.current?.key === restoredKey || releasedRef.current === restoredKey || flushingRef.current || stopping || !restoreDone) return
        if (activeRunId === null && busy) return
        if (shouldKeepQueue(queuedItems, activeRunId)) {
            restoredJudgedRef.current = { key: restoredKey, kept: true }
            return
        }
        if (!composerRef.current?.restore(mergeQueued(queuedItems))) return
        restoredJudgedRef.current = { key: restoredKey, kept: false }
        clearQueued()
    }, [open, queuedItems, restoredQueue, restoredKey, busy, stopping, restoreDone, activeRunId, clearQueued])

    // The message first in line leaves once the turn is over, as in a coworker's chat. `stopping` holds
    // it until the stop has answered, whichever button asked for it, and a run a refused stop left going
    // holds it until that run is over. A queue found waiting leaves only once kept behind the run still
    // holding its thread, when that run is over: a chat just back on a thread reads as free before it
    // knows that run.
    useQueuedFlush({
        flushingRef,
        queued,
        canFlush: shouldFlush({ queued, busy: busy || stopping || runLeftGoing, uploading, status, hasError: displayedError !== null }),
        status,
        mayLeave: () => {
            if (!restoredQueue || releasedRef.current === restoredKey) return true
            const kept = restoredJudgedRef.current?.key === restoredKey && restoredJudgedRef.current.kept
            return kept && restoreDone && activeRunId === null
        },
        claimFlush,
        send: text => sendMessage({ text }, { queued: true }),
        onSent: removeQueued,
    })

    const sendQueuedNow = useCallback(
        async (id: string) => {
            if (!queued) return
            // A queue found at load that a draft kept out of the composer: the click lets it go.
            if (restoredQueue) releasedRef.current = restoredKey
            promoteQueued(id)
            if (!(await stop())) toast.error(tChat('stopFailed'))
        },
        [queued, restoredQueue, restoredKey, promoteQueued, stop, tChat]
    )

    const queue = useMemo(
        () => ({
            items: queuedItems,
            pending: stopping,
            enqueue: (text: string) => enqueueMessage(text, activeRunId),
            onSendNow: (id: string) => void sendQueuedNow(id),
            onRemove: removeQueued,
            onClear: clearQueued,
        }),
        [queuedItems, stopping, activeRunId, enqueueMessage, sendQueuedNow, removeQueued, clearQueued]
    )

    const { filesOnEngine, rawUrlFor, readFile, sharedFiles, answerAttachments } = useForemanFiles({ open, sessionId })
    const stopTask = useMemo(() => (activeRunId ? (taskId: string) => void cancelSubRunAction(FOREMAN_AGENT_ID, activeRunId, taskId) : undefined), [activeRunId])

    const feedback = useMessageFeedback(sessionId, 'foreman')
    const { rate: rateMessage, votes } = feedback
    const messageActions = useMemo(() => ({ onRegenerate: regenerate, onRate: rateMessage, ratingOf: (messageId: string) => votes.get(messageId)?.rating ?? null }), [regenerate, rateMessage, votes])

    // A message is selected and deleted as in a coworker's chat. Its route replays no turn and a link
    // to one of its messages opens nothing, so it offers only Copy and Delete.
    const layerRef = useRef<ForemanChatLayerHandle>(null)
    const layerRootRef = useMemo<RefObject<HTMLElement | null>>(() => ({ get current() { return layerRef.current?.root() ?? null } }), [])
    const stopFollowing = useCallback(() => layerRef.current?.stopFollowing(), [])
    const composerFieldRef = useRef<HTMLTextAreaElement | null>(null)
    const readHistoryOrNothing = useCallback(() => readHistory().catch(() => []), [readHistory])
    const selection = useMessageActions({
        active: chatOnScreen && hasThreads,
        agentId: FOREMAN_AGENT_ID,
        agentName: tView('name', foremanName),
        sessionId,
        messages,
        setMessages,
        readHistory: readHistoryOrNothing,
        applyHistory,
        replay: NO_REPLAY,
        busy,
        rootRef: layerRootRef,
        stopFollowing,
        inputRef: composerFieldRef,
        arrival: 0,
        error,
        clearError,
        offered: FOREMAN_MESSAGE_ACTIONS,
    })

    const panelRef = useRef<HTMLDivElement>(null)
    const { onPointerDown: onHeaderPointerDown, dragOrigin } = useForemanDrag({ panelRef, placement })
    const dragging = useForemanStore(state => state.dropTarget !== null)
    const floating = placement.mode === 'float' || dragging
    const dockSide = placement.mode === 'dock' ? placement.side : null
    const dockedSide = dockedForemanSide({ open, placement, dragging })
    const [stackEl, setStackEl] = useState<HTMLElement | null>(null)
    const [slotEl, setSlotEl] = useState<HTMLDivElement | null>(null)
    useForemanSheetHeight({ panelRef, stackEl, slotEl })
    const { onPointerDown: onSheetPointerDown, toggleDetent } = useForemanSheetResize({ panelRef })
    useBoardCoverWhileMoving(dockedSide, dragging)
    const handleHeaderPointerDown = useCallback(
        (event: PointerEvent<HTMLElement>) => {
            onSheetPointerDown(event)
            if (!pinned) onHeaderPointerDown(event)
        },
        [onSheetPointerDown, onHeaderPointerDown, pinned]
    )

    // The same list of conversations in the top bar of the Simple view and in the header of the column.
    const history = (inBar: boolean) => hasThreads && <ForemanHistory inBar={inBar} open={historyOpen} onOpenChange={setHistoryOpen} waiting={threadWaiting} activeThreadId={inThread ? sessionId : null} onOpenGeneral={backToGeneral} onOpenThread={openThread} onNewTask={startNewChat} onThreadGone={threadGone} onChanged={refreshThreads} general={foremanGeneral} generalBusy={!inThread && busy} onGeneralCleared={startGeneralOver} />

    return (
        // `inert` rather than `hidden`: the folded column keeps its scroll position, it only has to
        // leave the tab order while it is at zero. Under `md` it is not a grid track but a sheet
        // rising from the bottom, as tall as what it holds (see `useForemanSheetHeight`) until it
        // is pulled up a notch (see `useForemanSheetResize`), and the board stays alive above it:
        // the placement chosen on desktop does not apply there. Up there, docked, nothing moves:
        // the track animates, never the panel. Floating, the panel leaves the grid for a corner of
        // the viewport, and it is what appears. Held by the header, it follows the pointer from the
        // viewport origin, `useForemanDrag` writes its translation.
        <div
            ref={panelRef}
            inert={!open}
            style={floating ? { ...floatSizeStyle(placement), ...(dragOrigin ? { transform: `translate3d(${dragOrigin.x}px, ${dragOrigin.y}px, 0)` } : null) } : undefined}
            className={cn(
                'absolute inset-0 z-50 min-w-0 overflow-hidden transition-transform duration-300 ease-in-out motion-reduce:transition-none max-md:top-auto md:translate-y-0',
                'max-md:h-[var(--foreman-sheet-drag-h,var(--foreman-sheet-detent-h,clamp(18rem,calc(var(--foreman-sheet-h,18rem)+var(--consent-inset,0px)),calc(96dvh-env(safe-area-inset-top)))))] max-md:max-h-[calc(96dvh-env(safe-area-inset-top))] max-md:min-h-[min(calc(var(--foreman-sheet-slot-h,0px)+4.5rem+var(--consent-inset,0px)),calc(96dvh-env(safe-area-inset-top)))] max-md:rounded-t-2xl max-md:border-t max-md:border-border max-md:shadow-2xl',
                'max-md:transition-[translate,height] max-md:duration-500 max-md:ease-[cubic-bezier(0.32,0.72,0,1)] max-md:data-[sheet-dragging]:max-h-none max-md:data-[sheet-dragging]:transition-none',
                !open && 'translate-y-full',
                floating
                    ? cn(
                          'md:fixed md:inset-auto md:z-50 md:overflow-visible',
                          FLOAT_SIZE_CLASSES,
                          dragging || placement.mode !== 'float'
                              ? 'md:top-0 md:left-0 md:transition-none'
                              : cn(FLOAT_CORNER_CLASSES[placement.corner], 'md:transition-[opacity,scale] md:duration-200 md:ease-out motion-reduce:md:transition-none'),
                          open === false && 'md:pointer-events-none md:scale-95 md:opacity-0'
                      )
                    : cn(
                          'md:relative md:inset-auto md:z-auto md:row-start-1 md:block md:transition-none',
                          dockSide === 'left' ? 'md:col-start-1' : 'md:col-start-3',
                          // Open, the track clips only on the board side, where it reveals the
                          // panel: everywhere else it would clip the shadow of the card it becomes.
                          // Closed it clips everything, otherwise that shadow would spill into the
                          // gutter.
                          open !== false && (dockSide === 'left' ? 'md:overflow-visible md:[clip-path:inset(-1rem_0_-1rem_-1rem)] md:rtl:[clip-path:inset(-1rem_-1rem_-1rem_0)]' : 'md:overflow-visible md:[clip-path:inset(-1rem_-1rem_-1rem_0)] md:rtl:[clip-path:inset(-1rem_0_-1rem_-1rem)]')
                      )
            )}
        >
            {/* Docked: the panel takes the track's width and its outer edge sticks to the track's,
                so it does not reflow while opening; the opening track reveals it from the screen
                edge, detaching it from the `overflow-hidden`. Both read --foreman-dock-track, set
                by BoardChatSplit. On mobile the background is opaque: there the panel is not a
                grid track but a sheet over the board, and the board must not show through. Docked
                from `md`, it becomes a card like the board, inset by the gap between them.
                Floating, it is a card over the board. The panel width applies only from `md`:
                anchored on a 390px screen, it would push the composer out of view. */}
            <div
                className={cn(
                    'absolute inset-y-0 flex w-full flex-col bg-background pb-[var(--consent-inset)]',
                    pinned && 'md:flex-row',
                    // Docked, the card runs from the top of the screen: an installed iPad draws its status bar over it.
                    !floating && 'md:top-[env(safe-area-inset-top,0px)]',
                    floating
                        ? 'end-0 md:inset-x-0 md:overflow-hidden md:rounded-xl md:border md:border-border md:shadow-2xl'
                        : pinned
                          ? // The rest of the card the list sits on, as a coworker's chat is: the list's edge is the line between them.
                            'end-0 [--chat-column:48rem] md:w-(--foreman-dock-track) md:overflow-hidden md:rounded-e-3xl md:border md:border-s-0 md:border-border md:shadow'
                          : cn(
                                'md:w-[calc(var(--foreman-dock-track)-8px)] md:overflow-hidden md:rounded-3xl md:border md:border-border md:shadow',
                                dockSide === 'left' ? 'start-0' : 'end-0'
                            )
                )}
            >
                {/* In the Simple view's middle its column sits beside the chat, as a coworker's card does. */}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {pinned ? (
                        <ForemanTopBar
                            conversations={conversations}
                            generalId={foremanGeneral?.id ?? null}
                            onNewTask={startNewChat}
                            active={open === true}
                            start={<DetailsToggle label={tView('card', foremanName)} avatar={<Orb size={24} facing="right" />} />}
                            history={history(true)}
                        />
                    ) : (
                        <ForemanHeader
                            placement={placement}
                            onDragPointerDown={handleHeaderPointerDown}
                            onToggleSheetDetent={toggleDetent}
                            onNewChat={startNewChat}
                            thread={threadOnScreen}
                            onBackToGeneral={backToGeneral}
                            history={history(false)}
                        />
                    )}
                    {/* Hidden rather than unmounted off the Assistant tab: a round trip to
                        Routines must lose neither the composer draft nor the position in the
                        conversation. */}
                    <div className={onRoutines ? 'hidden' : 'contents'}>
                        {/* General keeps one key whatever id it gets from the server: only a thread slides. */}
                        <PanelSteps stepKey={inThread ? sessionId : 'general'} depth={inThread ? 1 : 0}>
                            <ForemanChatLayer
                                orbPaused={!open}
                                messages={messages}
                                older={generalWindow.edge}
                                windowStart={generalWindow.windowStart}
                                streaming={busy}
                                runHeld={activeRunId !== null}
                                restored={restoreDone}
                                error={noticeError}
                                limitResumesAt={limitResumesAt}
                                onWidgetAnswer={answerWidget}
                                onWidgetDismiss={dismissWidget}
                                skillProposals={transcriptProposals}
                                onOpenTable={hasCard ? openCardTable : undefined}
                                pending={pendingWidget}
                                answerAttachments={answerAttachments}
                                onSuggestion={sendOrQueue}
                                onPrefill={prefill}
                                onStop={handleStop}
                                onRetry={canRetry ? retryLastTurn : undefined}
                                onStopTask={stopTask}
                                actions={messageActions}
                                rawUrlFor={rawUrlFor}
                                readFile={readFile}
                                sharedFiles={sharedFiles}
                                threads={generalWindow.threads}
                                onOpenThread={openThread}
                                underCrumb={inThread}
                                framed={pinned}
                                onStackElement={setStackEl}
                                wrap={hasThreads ? selection.wrap : undefined}
                                selectedId={selection.selectedId}
                                handleRef={layerRef}
                                className="min-h-0 flex-1"
                            />
                        </PanelSteps>
                        <ResumeChatPill resume={resume} onContinue={openThread} onDismiss={dismissResume} />
                        <ForemanComposerSlot
                            ref={setSlotEl}
                            framed={pinned}
                            placeholder={framedPlaceholder}
                            aside={!!pendingWidget && !keepsComposer(pendingWidget)}
                            composerRef={composerRef}
                            sessionId={sessionId}
                            uid={composerUid}
                            status={status}
                            busy={busy}
                            queue={queue}
                            onSend={sendOrQueue}
                            onStop={handleStop}
                            onUploadingChange={setUploading}
                            filesOnEngine={filesOnEngine}
                            contextStats={contextStats}
                            onComposerKeyDown={hasThreads ? selection.onComposerKeyDown : undefined}
                            fieldRef={composerFieldRef}
                            above={skillProposals.pinned.length > 0 && <SkillProposalDock agentId={FOREMAN_AGENT_ID} proposals={skillProposals.pinned} pendingId={skillProposals.pendingId} onDecide={skillProposals.decide} />}
                        />
                    </div>
                    {selection.dialog}
                    <MessageFeedbackDialog open={feedback.dialogOpen} rating={feedback.dialogRating} onOpenChange={feedback.onDialogOpenChange} onSubmit={feedback.submitDetails} />
                    {onRoutines && !hasCard && <ForemanRoutines docked={placement.mode === 'dock'} className="min-h-0 flex-1 pt-24" />}
                    {onRoutines && hasCard && (
                        <div className="flex min-h-0 flex-1 flex-col pt-28 md:pt-24">
                            <ForemanCard onClose={() => useForemanStore.getState().setTab('assistant')}>
                                <ForemanRoutines docked={placement.mode === 'dock'} className="min-h-0 flex-1" />
                            </ForemanCard>
                        </div>
                    )}
                </div>
                {pinned && details.mounted && (
                    <DetailsColumn label={tDetails('label', { name: tView('name', foremanName) })} open={detailsShown} slideIn={restoredOnce && details.slides} onClose={() => useSimpleDetailsStore.getState().setWanted(false)}>
                        <ForemanDetails shown={detailsShown} onClose={() => useSimpleDetailsStore.getState().setWanted(false)} />
                    </DetailsColumn>
                )}
            </div>
            {placement.mode === 'float' && !dragging && open && !pinned && <ForemanResizeHandle panelRef={panelRef} placement={placement} />}
            {placement.mode === 'dock' && !dragging && open && !pinned && <ForemanDockResizeHandle panelRef={panelRef} placement={placement} />}
        </div>
    )
}
