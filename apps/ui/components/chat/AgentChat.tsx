'use client'

import { ModelSelector } from '@/components/agent/ModelSelector'
import { Context } from '@/components/ai-elements/context'
import { Conversation, ConversationContent, ConversationEmptyState, type ConversationHandle, ConversationScrollButton } from '@/components/ai-elements/conversation'
import { Message, MessageContent } from '@/components/ai-elements/message'
import { Suggestion, Suggestions } from '@/components/ai-elements/suggestion'
import { AgentChatFooter } from '@/components/chat/agent-chat/AgentChatFooter'
import { AgentChatPendingHitl } from '@/components/chat/agent-chat/AgentChatPendingHitl'
import { useAlertAcknowledge } from '@/components/chat/agent-chat/useAlertAcknowledge'
import { useChatModelControls } from '@/components/chat/agent-chat/useChatModelControls'
import { useCoworkerConversation, type AgentChatSessionInsert } from '@/components/chat/agent-chat/useCoworkerConversation'
import { useCoworkerHistory } from '@/components/chat/agent-chat/useCoworkerHistory'
import { useCoworkerQueue } from '@/components/chat/agent-chat/useCoworkerQueue'
import { useReplayedRunError } from '@/components/chat/agent-chat/useReplayedRunError'
import { useResumeAfterUpgrade } from '@/components/chat/agent-chat/useResumeAfterUpgrade'
import { ChatActivityLoader } from '@/components/chat/ChatActivityLoader'
import { ChatComposer, type ChatComposerHandle } from '@/components/chat/ChatComposer'
import { useMachineComposerGate } from '@/components/machine/useMachineComposerGate'
import { ChatScreen } from '@/components/chat/ChatScreen'
import { ChatTranscript } from '@/components/chat/ChatTranscript'
import { ComposerSubscriptionCta } from '@/components/chat/ComposerSubscriptionCta'
import { ConversationErrorNotice } from '@/components/chat/ConversationErrorNotice'
import { FeatureRequestConversationProvider } from '@/components/chat/feature-request/FeatureRequestConversation'
import { InstallGate } from '@/components/chat/InstallGate'
import { mentionMenuBox, useMentionAutocomplete, type MentionAgent, type MentionMenuBox, type MentionPeople, type MentionSlashCommand } from '@/components/chat/MentionAutocomplete'
import { useMessageActions } from '@/components/chat/message-actions/useMessageActions'
import { MessageFeedbackDialog } from '@/components/chat/MessageFeedbackDialog'
import { OlderMessagesEdge } from '@/components/chat/OlderMessagesEdge'
import { QuoteSelectionPill, useQuoteSelection } from '@/components/chat/quote/QuoteSelectionPill'
import { QuoteReplyContext, useQuoteReply, type QuoteSide } from '@/components/chat/quote/useQuoteReply'
import { useMentionComputers } from '@/components/computers/useMentionComputers'
import { SkeletonChat } from '@/components/ui/skeleton'
import { BudgetExhaustedNotice } from '@rerun/cloud/billing.client'
import type { QuestionFormHandle } from '@rerun/ui/chat'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import type { CatalogEntry } from '@rerun/ui/new-agent'

import { updateAgentConfigAction } from '@/app/api/_actions/agent.actions'
import { restoreConversationAction } from '@/app/api/_actions/session.actions'
import type { ThreadFeed } from '@/hooks/useAgentThreads'
import { draftConversationId, readAgentModel, useAgentModel } from '@/hooks/useAgentModel'
import { useAgentBuddyMood } from '@/hooks/useAgentBuddyMood'
import { invalidateAgentSkillSummaries } from '@/hooks/useAgentSkillSummaries'
import { useArriveByTop } from '@/hooks/useArriveByTop'
import { useConnectorServices } from '@/hooks/useConnectorServices'
import { useMemberProfiles } from '@/hooks/useMemberProfiles'
import { useMessageFeedback } from '@/hooks/useMessageFeedback'
import { useQueuedMessage } from '@/hooks/useQueuedMessage'
import { useSessionLimitPause } from '@/hooks/useSessionLimitPause'
import { useSideQuestion, useSideQuestionCommands } from '@/hooks/useSideQuestion'
import { useSkillProposals } from '@/hooks/useSkillProposals'
import { stepGroupShowsActivity } from '@/lib/agent-chat-loader'
import { classifyChatError, installInFlightOf, unwrapChatError } from '@/lib/chat-error'
import { findPendingHitl, pendingMcpSignIn, pendingTakeover, serializeSpendDecision, HITL_CANCELLED, type SpendDecision } from '@/lib/chat-hitl'
import { summarizePendingHitl } from '@/lib/chat/hitl-cue'
import { buildInstallMessage } from '@/lib/chat/install-marker'
import { authorIdOf, authorShortName, authorTurnsOf, FORMER_MEMBER } from '@/lib/chat/message-author'
import { turnRanOutOfPaidCredit } from '@/lib/chat/paid-data-credit'
import { modelContextWindow } from '@/lib/engine/models'
import { useMentionsStore } from '@/stores/mentions.store'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { track } from '@rerun/analytics/client'
import { isClaudePlanOffered } from '@rerun/cloud/billing'
import { COWORKER_STARTER_SUGGESTIONS, ORGANIZATION_AUTHOR_ID, QUOTE_FROM_USER, runUsesScreen, screenSite } from '@rerun/contracts'
import { scrollFadeMask, useScrollEdges } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'

export type { AgentChatSessionInsert } from '@/components/chat/agent-chat/useCoworkerConversation'

const SCROLL_FADE = 32

type AgentChatProps = {
    uid: string
    active: boolean
    agentId: string
    agentName: string
    sessionId: string | null
    // The conversation to show is still being looked up (General's): its history is on its way, not empty.
    sessionPending?: boolean
    onSessionCreated: (id: string) => void
    initialRunId?: string | null
    // Bumped each time the conversation is opened from somewhere else (a notification, the inbox):
    // it then lands on its latest message, or on the top of the question it is waiting on.
    arrival?: number
    // A link to one message opened the conversation: it is selected and brought into view.
    focusMessageId?: string
    mentionAgents?: MentionAgent[]
    // `null` while the agent's skills are not read yet.
    mentionSkills?: { slug: string; name: string; description?: string }[] | null
    // The teammates `@` offers under the coworkers; none in a conversation nobody else is in.
    mentionPeople?: MentionPeople | null
    sessionWorking?: boolean
    sessionIdle?: boolean
    alertPending?: boolean
    body?: Record<string, unknown>
    header?: ReactNode
    suppressEmptyState?: boolean
    setup?: { pending: boolean; prompt: string; skipped: boolean; sessionId: string | null }
    onSetupSkipped?: () => void
    // Opens the conversation the agent's install already runs in.
    onOpenInstall?: (sessionId: string) => void
    onRunFinished?: () => void
    onSessionInserted?: (session: AgentChatSessionInsert) => void
    onSessionStatusChange?: (sessionId: string, status: 'working' | 'idle' | 'error') => void
    onMessageSent?: () => void
    // Opens a blank conversation with this coworker, the way out of one it cannot reach.
    onNewConversation?: () => void
    // General only: the coworker's threads, each hung under the message it was opened after.
    threadFeed?: ThreadFeed
    onOpenThread?: (sessionId: string, title: string) => void
    composerPlaceholder?: string
    // Floats between the transcript and the composer.
    aboveComposer?: ReactNode
}

const NO_SIDE_COMMANDS: MentionSlashCommand[] = []

export function AgentChat({ uid, active, agentId, agentName, sessionId, sessionPending = false, onSessionCreated, initialRunId, arrival = 0, focusMessageId, mentionAgents = [], mentionSkills = [], mentionPeople = null, sessionWorking = false, sessionIdle = false, alertPending = false, body, header, suppressEmptyState = false, setup, onSetupSkipped, onOpenInstall, onRunFinished, onSessionInserted, onSessionStatusChange, onMessageSent, onNewConversation, threadFeed, onOpenThread, composerPlaceholder, aboveComposer }: AgentChatProps) {
    const t = useTranslations('chat.agentChat')
    const tHitlCue = useTranslations('chat.hitlCue')
    const { workspace, user, organizationStaff } = useSession()
    const authorId = organizationStaff ? ORGANIZATION_AUTHOR_ID : user?.id

    const sessionIdRef = useRef(sessionId)
    sessionIdRef.current = sessionId

    const onMessageSentRef = useRef(onMessageSent)
    onMessageSentRef.current = onMessageSent

    const queueState = useQueuedMessage(uid)

    // The composer owns its own text, draft and attachments (see ChatComposer). What is left here
    // is the handle, for the two paths that hand a message back to it.
    const composerRef = useRef<ChatComposerHandle | null>(null)

    // A pending ask_user replaces the composer, and its free answer takes the mentions over.
    const questionFormRef = useRef<QuestionFormHandle | null>(null)

    // Picking a mention writes `el.value` directly, which fires no React change event, so the
    // hook hands the new text back to whichever of the two is mounted to keep its value in sync.
    const syncMentionTarget = useCallback((text: string) => {
        composerRef.current?.sync(text)
        questionFormRef.current?.sync(text)
    }, [])
    const mentionComputers = useMentionComputers()
    const side = useSideQuestion({ kind: 'coworker', agentId, sessionId, pick: () => readAgentModel(agentId, sessionIdRef.current ?? draftConversationId(uid)) }, agentName)
    const sideCommands = useSideQuestionCommands(side)
    // `/btw` only where the composer holds the field: a pending question's answer shares it, with no
    // strip nor card to show for it. Set below, once the pending question is known.
    const [sideOffered, setSideOffered] = useState(true)
    const { inputRef, menu: mentionMenu, tokens: mentionTokens, commands: mentionCommands, textareaProps: mentionTextareaProps } = useMentionAutocomplete(mentionAgents, mentionSkills, syncMentionTarget, mentionComputers.computers, mentionComputers.refresh, undefined, sideOffered ? sideCommands : NO_SIDE_COMMANDS, mentionPeople)

    // The field is the composer in the footer or a pending question's answer in the thread, so the
    // menu is placed against the whole chat and sits on the field wherever it is.
    const chatRootRef = useRef<HTMLDivElement>(null)
    const [mentionMenuPlace, setMentionMenuPlace] = useState<MentionMenuBox | null>(null)
    const mentionMenuOpen = mentionMenu !== null
    useLayoutEffect(() => {
        const root = chatRootRef.current
        const input = inputRef.current
        if (!mentionMenuOpen || !root || !input) return
        setMentionMenuPlace(mentionMenuBox(input, root))
    }, [mentionMenuOpen, inputRef])

    // An attachment in flight holds the queued message back until its last byte.
    const [uploading, setUploading] = useState(false)

    const buddyMood = useAgentBuddyMood(agentId)
    const uploadTarget = useMemo(() => ({ kind: 'agent', agentId }) as const, [agentId])

    // Per-conversation model override (see useAgentModel).
    const conversationId = sessionId ?? draftConversationId(uid)
    const { selection: modelSelection, select: selectModel } = useAgentModel(agentId, conversationId)

    // A long conversation holds its last turns, the older ones read as the person scrolls up.
    const conversationRef = useRef<ConversationHandle | null>(null)
    const scrollRef = useMemo<RefObject<HTMLElement | null>>(() => ({ get current() { return conversationRef.current?.scrollRef.current ?? null } }), [])

    const conversation = useCoworkerConversation({ uid, active, agentId, sessionId, sessionIdRef, authorId, model: modelSelection, body, focusMessageId, threadFeed, conversationRef, composerRef, queue: { length: queueState.queue.length, rebind: queueState.rebind, enqueue: queueState.enqueue }, onSessionCreated, onSessionInserted, onSessionStatusChange, onRunFinished })
    const { messages, setMessages, status, error, clearError, messagesRef, readHistoryOrNothing, applyHistory, reconnecting, runError, setRunError, contextStats, send: sendMessage, regenerate: replayTurn, retryLastTurn, forgetLastSent, stopping, stopCoworkerRun: stopRun, activeRunIdRef, generalWindow, askNotificationPermission } = conversation

    const [scroller, setScroller] = useState<HTMLElement | null>(null)
    const [chatRoot, setChatRoot] = useState<HTMLElement | null>(null)
    useEffect(() => {
        setScroller(conversationRef.current?.scrollRef.current ?? null)
        setChatRoot(chatRootRef.current)
    }, [])
    const scrollEdges = useScrollEdges(scroller, { fadeSize: SCROLL_FADE })
    const scrollMask = scrollFadeMask(scrollEdges)

    // What the user already typed stays, after the reply: they may have pasted the value first.
    const draftReply = useCallback(
        (text: string) => {
            const el = inputRef.current
            if (!composerRef.current?.restore(text) && el && !el.value.startsWith(text)) {
                el.value = `${text}${el.value.trimStart()}`
                el.setSelectionRange(el.value.length, el.value.length)
                composerRef.current?.sync(el.value)
            }
            composerRef.current?.focus()
        },
        [inputRef]
    )

    // Only on a conversation nobody has spoken in yet: once the install is under way, the user
    // answers the agent's questions like in any other chat, and a fresh tab offers the button again.
    const showInstallGate = !!setup?.pending && !setup.skipped && messages.length === 0
    const connectors = useConnectorServices(agentId)
    const installApps = useMemo(() => {
        const bySlug = new Map<string, CatalogEntry>()
        for (const service of connectors.map.values()) {
            if (!service.custom && !bySlug.has(service.slug)) bySlug.set(service.slug, { slug: service.slug, name: service.name, icon: service.icon, category: service.category })
        }
        return [...bySlug.values()]
    }, [connectors.map])

    // A request the turn stopped on (ask_user, request_approval…) ends the turn; the answer comes
    // back as a plain message of the user. Closing a block ends the conversation without answering
    // it. A live call never reads `idle` (it goes `working` then `awaiting_*`), so an idle session is
    // one whose block was closed, and it stays closed across a reload.
    const [dismissedHitlCallId, setDismissedHitlCallId] = useState<string | null>(null)

    const pendingHitl = useMemo(() => {
        if (status === 'streaming' || status === 'submitted') return null
        if (sessionIdle) return null
        return findPendingHitl(messages, dismissedHitlCallId)
    }, [messages, status, sessionIdle, dismissedHitlCallId])

    // A tab kept mounted keeps the place it was read at, which may be far up the thread: being
    // sent here re-arms the follow. Once per arrival, so coming back to it by its tab later does not.
    const arrivedRef = useRef(0)
    useEffect(() => {
        if (!active || arrival === arrivedRef.current) return
        arrivedRef.current = arrival
        conversationRef.current?.scrollToBottom('instant')
    }, [active, arrival])
    const pendingHitlRef = useArriveByTop(conversationRef, pendingHitl ? `${pendingHitl.toolCallId}:${arrival}` : null)
    const pendingCue = useMemo(() => (pendingHitl ? { key: pendingHitl.toolCallId, summary: summarizePendingHitl(pendingHitl.kind, pendingHitl.input, tHitlCue), blockRef: pendingHitlRef } : null), [pendingHitl, pendingHitlRef, tHitlCue])

    const alert = useAlertAcknowledge({ sessionId, alertPending, messages, onSessionStatusChange })

    // Raised by the agent mid-turn, decided here without a message and without a run: accepting
    // starts the writing on the engine and this row reports it when it lands.
    const skillProposals = useSkillProposals(agentId, sessionId ?? null, status)

    // An accepted proposal is written in the background and lands after the turn that raised it,
    // so the `/` menu learns about the new skill here rather than from the end of a run.
    const undecidedProposalIdsRef = useRef<ReadonlySet<string>>(new Set())
    useEffect(() => {
        const undecided = new Set<string>()
        let landed = false
        for (const proposal of skillProposals.proposals.values()) {
            if (proposal.status === 'proposed' || proposal.status === 'accepted') undecided.add(proposal.id)
            else if (proposal.status === 'applied' && undecidedProposalIdsRef.current.has(proposal.id)) landed = true
        }
        undecidedProposalIdsRef.current = undecided
        if (landed) invalidateAgentSkillSummaries(agentId)
    }, [skillProposals.proposals, agentId])

    // Opening a conversation reads its results, and a run finishing while it is on screen is read too.
    useEffect(() => {
        if (!active || !sessionId) return
        return useUnseenRunsStore.getState().view(sessionId)
    }, [active, sessionId])

    // And it reads what a teammate mentioned you for in it, including one landing while it is open.
    const mentionedHere = useMentionsStore(s => !!sessionId && s.mentions.some(mention => mention.conversationId === sessionId))
    useEffect(() => {
        if (active && sessionId && mentionedHere) useMentionsStore.getState().readConversation(sessionId)
    }, [active, sessionId, mentionedHere])

    const { budgetNotice, creditHasRoom, replayedRunErrorRef, showReplayedRunError } = useReplayedRunError({ status, setRunError })

    const { historyAwaited, attachRunId, snapshotRun } = useCoworkerHistory({ active, agentId, sessionId, sessionPending, sessionWorking, initialRunId, sessionIdRef, activeRunIdRef, conversation, proposals: skillProposals, showReplayedRunError })

    // Whether the conversation is busy at all, this tab's own stream included. It decides the
    // loader, whether a message goes out or waits in the queue, and what the send button offers.
    const showLoader = status === 'submitted' || status === 'streaming' || sessionWorking || reconnecting

    const prevStatusRef = useRef(status)
    useEffect(() => {
        if (status === 'submitted' && prevStatusRef.current !== 'submitted') {
            track('agent_run_started', { agent_id: agentId })
        }
        prevStatusRef.current = status
    }, [status, agentId])

    const prevRunErrorRef = useRef<string | null>(null)
    useEffect(() => {
        // A run that reached the engine is reported by the hub when it ends. A budget refusal can stop
        // the request before any run exists, so that one is only visible from here.
        if (runError && !prevRunErrorRef.current && runError !== replayedRunErrorRef.current && classifyChatError(unwrapChatError(runError)) === 'budget') {
            track('agent_run_failed', { agent_id: agentId, error_type: 'budget_exhausted' })
        }
        prevRunErrorRef.current = runError
    }, [runError, agentId, replayedRunErrorRef])

    const handleStop = useCallback(() => {
        void stopRun()
    }, [stopRun])

    // "Always allow" is written before the reply goes out, so the run the reply starts already reads
    // it. A failed write leaves the approval itself standing, scoped to its estimate, and the reply
    // drops the flag: the coworker would otherwise read that paid data no longer asks while the
    // engine still holds it to this estimate.
    const submitSpend = useCallback(
        async (decision: SpendDecision) => {
            let granted = decision
            if (decision.always && agentId) {
                const result = await updateAgentConfigAction(agentId, { paidDataAlwaysAllow: true })
                if (!result.success) {
                    toast.error(t('alwaysAllowFailed'))
                    granted = { purpose: decision.purpose, decision: 'approved' }
                }
            }
            sendMessage({ text: serializeSpendDecision(granted) })
        },
        [agentId, sendMessage, t]
    )

    const dismissHitl = useCallback(
        (toolCallId: string) => {
            setDismissedHitlCallId(toolCallId)
            void stopRun()
        },
        [stopRun]
    )

    // The install this tab just asked for already runs in another conversation, started from a tab
    // or a device this one had not heard of yet. Nothing was sent: the tab goes back to blank and
    // the user lands in the install under way.
    useEffect(() => {
        if (!error) return
        const inFlight = installInFlightOf(error.message)
        if (!inFlight) return
        forgetLastSent()
        setMessages([])
        clearError()
        onOpenInstall?.(inFlight.sessionId)
    }, [error, forgetLastSent, setMessages, clearError, onOpenInstall])

    const clearRunError = useCallback(() => setRunError(null), [setRunError])
    const clearFailure = useCallback(() => {
        setRunError(null)
        clearError()
    }, [setRunError, clearError])
    const models = useChatModelControls({ pickerKey: uid, agentId, sessionId, selectModel, clearFailure })
    const machineGate = useMachineComposerGate()
    const composerGate = machineGate && !machineGate.ready ? machineGate : { ready: models.modelReady, onBlocked: models.blockSend, hint: models.modelHint ?? machineGate?.hint }
    const { features } = models

    const stopFollowing = useCallback(() => conversationRef.current?.stopScroll(), [])
    const focusComposer = useCallback(() => composerRef.current?.focus(), [])
    const messageActions = useMessageActions({ active, agentId, agentName, sessionId, messages, setMessages, readHistory: readHistoryOrNothing, applyHistory, replay: replayTurn, busy: status === 'submitted' || status === 'streaming', rootRef: chatRootRef, stopFollowing, inputRef, focusMessageId, arrival, error, clearError })
    // Inline, this arrow would be a new prop on every render and would defeat the transcript's memo.
    const { regenerateReply: handleRegenerate, onComposerKeyDown } = messageActions
    const composerTextareaProps = useMemo(
        () => ({
            ...mentionTextareaProps,
            onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
                mentionTextareaProps.onKeyDown(event)
                onComposerKeyDown(event)
            },
        }),
        [mentionTextareaProps, onComposerKeyDown]
    )
    const messageFeedback = useMessageFeedback(sessionId)
    const continueInterruptedRun = useCallback(() => sendMessage({ text: t('continueWhereLeftOff') }), [sendMessage, t])

    const pickTaskBackUp = useCallback(() => {
        clearFailure()
        continueInterruptedRun()
    }, [clearFailure, continueInterruptedRun])
    const { resumeAfterUpgrade, trialUpgrade } = useResumeAfterUpgrade({ coworker: agentName, sessionId, upgradeLanded: workspace?.subscription_status !== 'trialing' && creditHasRoom, resumePicks: models.resumePicks, pickTaskBackUp })
    const canRetry = messages.some(message => message.role === 'user')
    // A message sent to an archived thread: restoring it sends that message again.
    const restoreAndRetry = useCallback(async () => {
        if (!sessionId) return
        const restored = await restoreConversationAction(sessionId)
        if (restored.ok) retryLastTurn()
    }, [sessionId, retryLastTurn])

    // Read through a ref: the transcript is memoised, and the board passes a new arrow on each render.
    const onOpenThreadRef = useRef(onOpenThread)
    useEffect(() => {
        onOpenThreadRef.current = onOpenThread
    })
    const openThread = useCallback((threadId: string, title: string) => onOpenThreadRef.current?.(threadId, title), [])
    const authorIds = useMemo(() => [...new Set(authorTurnsOf(messages).flatMap(turn => (turn.authorId ? [turn.authorId] : [])))], [messages])
    const profileOf = useMemberProfiles(workspace?.id, authorIds)
    // A passage of the person is theirs; one of another member of a shared conversation is named.
    const quotedAuthorOf = useCallback(
        (side: QuoteSide, messageId: string) => {
            if (side === 'assistant') return agentName
            const message = messagesRef.current.find(item => item.id === messageId)
            const messageAuthor = message ? authorIdOf(message) : undefined
            if (!messageAuthor || messageAuthor === authorId) return QUOTE_FROM_USER
            return authorShortName(profileOf(messageAuthor) ?? FORMER_MEMBER)
        },
        [agentName, authorId, profileOf, messagesRef]
    )
    const quoteReply = useQuoteReply({ rootRef: chatRootRef, authorOf: quotedAuthorOf, focusComposer, stopFollowing, conversationKey: sessionId })

    const displayedError = runError || (error && !reconnecting) ? unwrapChatError(runError ?? error?.message) : null
    const errorKind = displayedError === null ? null : classifyChatError(displayedError)
    const limitResumesAt = useSessionLimitPause(sessionId, errorKind === 'usage_limit', () => {
        replayedRunErrorRef.current = null
        clearFailure()
    })
    const outOfPaidCredit = useMemo(() => turnRanOutOfPaidCredit(messages), [messages])

    const queue = useCoworkerQueue({ active, sessionId, queue: queueState, status, busy: showLoader, stopping, uploading, hasError: displayedError !== null, attachRunId, activeRunIdRef, snapshotRun, composerRef, conversationRef, send: sendMessage, stopRun, clearRunError, askNotificationPermission, onMessageSent })

    // A request for the Rerun team leaves the composer in place: the person may skip it by just
    // going on with the conversation.
    const composerKept = !pendingHitl || pendingHitl.kind === 'feature'
    const footerVisible = composerKept || !!alert.pendingAlert || skillProposals.pinned.length > 0
    // A quote goes to the composer: none while it is away (a question, the install's gate).
    const composerHoldsField = composerKept && !showInstallGate
    const canQuote = active && composerHoldsField
    if (sideOffered !== composerHoldsField) setSideOffered(composerHoldsField)
    const quoteSelection = useQuoteSelection({ rootRef: chatRootRef, scroller, enabled: canQuote, onQuote: quoteReply.quoteFrom })

    const takeoverAsk = pendingHitl?.kind === 'takeover' ? { callId: pendingHitl.toolCallId, request: pendingTakeover(pendingHitl.input) } : null
    const runOnScreen = useMemo(() => runUsesScreen(messages), [messages])
    // The live screen stands in for the activity loader while the run works on it.
    const screenShown = (showLoader && runOnScreen) || !!takeoverAsk
    const featureRequestConversation = useMemo(() => ({ sessionId: sessionId ?? null, scope: 'agent' as const }), [sessionId])
    const activityLoader = showLoader && !stepGroupShowsActivity(messages.at(-1)) ? <ChatActivityLoader agentId={agentId} message={messages.at(-1)} indicator={<AgentBuddy agentId={agentId} mood="working" size={24} facing="right" />} /> : null
    const modelSlot = <ModelSelector agentId={agentId} agentName={agentName} conversationId={conversationId} pickerKey={uid} {...models.selectorReports} />
    const switchModelAndContinue = features.modelPicker ? models.switchModelAndContinue : undefined

    return (
        <FeatureRequestConversationProvider value={featureRequestConversation}>
            <div ref={chatRootRef} data-chat-scrolled={active && scrollEdges.top > 0 ? '' : undefined} data-quote-enabled={canQuote || undefined} className="relative flex flex-1 flex-col overflow-hidden">
                {header}
                {/* History lands after mount, as a resize: animating it would scroll the whole
                    conversation in front of the user. Only a reply being written is followed smoothly. */}
                <QuoteReplyContext value={canQuote ? quoteReply.context : null}>
                    <Conversation className="flex-1" contextRef={conversationRef} initial="instant" resize={status === 'streaming' || status === 'submitted' ? 'smooth' : 'instant'}>
                        <div className="h-full" style={{ maskImage: scrollMask, WebkitMaskImage: scrollMask }}>
                            <ConversationContent className="mx-auto w-full max-w-[var(--chat-column,none)]">
                                {historyAwaited && <SkeletonChat className="py-2" />}
                                <OlderMessagesEdge rootRef={scrollRef} {...generalWindow.edge} />
                                <ChatTranscript
                                    messages={messages}
                                    agentId={agentId}
                                    agentName={agentName}
                                    sessionId={sessionId}
                                    streaming={status === 'streaming' || status === 'submitted'}
                                    showLoader={showLoader}
                                    historyAwaited={historyAwaited}
                                    windowStart={generalWindow.windowStart}
                                    hitlPending={!!pendingHitl}
                                    pendingHitlToolCallId={pendingHitl?.toolCallId}
                                    pendingMcpSignIn={pendingHitl?.kind === 'mcp' ? pendingMcpSignIn(pendingHitl.input).name : undefined}
                                    pendingAlertToolCallId={alert.pendingAlert?.toolCallId ?? undefined}
                                    quickRepliesOpen={!showLoader && !pendingHitl && !alert.pendingAlert && displayedError === null}
                                    activeRunId={activeRunIdRef.current}
                                    installing={setup?.pending === true}
                                    wrap={messageActions.wrap}
                                    selectedId={messageActions.selectedId}
                                    onSendMessage={sendMessage}
                                    onDraftReply={draftReply}
                                    onRegenerate={handleRegenerate}
                                    onRateMessage={messageFeedback.rate}
                                    votes={messageFeedback.votes}
                                    skillProposals={skillProposals.proposals}
                                    decidingProposalId={skillProposals.pendingId}
                                    onDecideProposal={skillProposals.decide}
                                    pinnedProposalIds={skillProposals.pinnedIds}
                                    mentions={mentionTokens}
                                    threads={threadFeed?.threads}
                                    onOpenThread={openThread}
                                    profileOf={profileOf}
                                />
                                {messages.length === 0 && !threadFeed?.threads.length && !suppressEmptyState && !historyAwaited && !showInstallGate && (
                                    <ConversationEmptyState>
                                        <AgentBuddy agentId={agentId} mood={buddyMood} size={96} closesEyesAtRest />
                                        <div className="space-y-1">
                                            <h3 className="font-medium text-sm">{t('emptyTitle')}</h3>
                                            <p className="text-muted-foreground text-sm">{t('emptyDescription')}</p>
                                        </div>
                                        <Suggestions className="mt-2 justify-center">
                                            {COWORKER_STARTER_SUGGESTIONS.map(s => (
                                                <Suggestion key={s} suggestion={s} onClick={text => sendMessage({ text })} />
                                            ))}
                                        </Suggestions>
                                    </ConversationEmptyState>
                                )}
                                {pendingHitl && pendingHitl.kind !== 'takeover' && <AgentChatPendingHitl key={pendingHitl.toolCallId} pending={pendingHitl} agentId={agentId} agentName={agentName} sessionId={sessionId} blockRef={pendingHitlRef} questionFormRef={questionFormRef} textareaRef={inputRef} textareaProps={mentionTextareaProps} send={sendMessage} submitSpend={submitSpend} dismiss={dismissHitl} />}
                                {screenShown && (
                                    <ChatScreen
                                        agentId={agentId}
                                        active={active}
                                        site={screenSite(messages, takeoverAsk?.request.url ?? null)}
                                        takeoverAsk={takeoverAsk}
                                        onTakeoverDone={summary => sendMessage({ text: summary })}
                                        onTakeoverSkip={() => sendMessage({ text: HITL_CANCELLED.takeover })}
                                        scroller={scroller}
                                        floatingHost={chatRoot}
                                        arriveRef={takeoverAsk ? pendingHitlRef : undefined}
                                        fallback={activityLoader}
                                    />
                                )}
                                {!screenShown && activityLoader}
                                {outOfPaidCredit && !showLoader && displayedError === null && (
                                    <Message from="assistant">
                                        {/* Paid data only runs on Rerun credit: connecting a Claude or ChatGPT plan would not buy it. */}
                                        <MessageContent>
                                            <BudgetExhaustedNotice {...budgetNotice} trialing={budgetNotice.trialing || resumeAfterUpgrade} {...trialUpgrade} />
                                        </MessageContent>
                                    </Message>
                                )}
                                {displayedError !== null && errorKind !== null && (
                                    <ConversationErrorNotice
                                        error={{ kind: errorKind, message: displayedError }}
                                        limitResumesAt={limitResumesAt}
                                        limit={{ onSwitchModel: switchModelAndContinue, switchDisabledReason: models.switchDisabledReason }}
                                        budget={{ onConnectProvider: features.aiProviders ? models.connectProvider : undefined, ownConnection: features.modelPicker ? models.runOnOwnConnection : undefined, trialing: budgetNotice.trialing || resumeAfterUpgrade, ...trialUpgrade }}
                                        provider={{ onSwitchModel: errorKind === 'usage_limit' ? switchModelAndContinue : features.modelPicker ? models.switchModel : undefined, switchDisabledReason: models.switchDisabledReason, onReconnect: features.aiProviders ? models.reconnectProvider : undefined, onStopRun: handleStop, onContinue: continueInterruptedRun, onRetry: canRetry ? retryLastTurn : undefined, onNewConversation, onRestore: sessionId ? () => void restoreAndRetry() : undefined }}
                                    />
                                )}
                            </ConversationContent>
                        </div>
                        <ConversationScrollButton pending={pendingCue} />
                    </Conversation>
                </QuoteReplyContext>
                {quoteSelection.pending && <QuoteSelectionPill pending={quoteSelection.pending} onReply={quoteSelection.take} />}
                {messageActions.dialog}
                <MessageFeedbackDialog open={messageFeedback.dialogOpen} rating={messageFeedback.dialogRating} onOpenChange={messageFeedback.onDialogOpenChange} onSubmit={messageFeedback.submitDetails} />

                {mentionMenu && mentionMenuPlace && <div className="absolute" style={mentionMenuPlace}>{mentionMenu}</div>}
                {aboveComposer}
                {footerVisible && (
                    <AgentChatFooter
                        agentId={agentId}
                        alert={alert.pendingAlert ? { message: alert.pendingAlert.message, at: alert.alertAt, pending: alert.acknowledging, onAcknowledge: () => void alert.acknowledgeAlert(), onRunAnyway: alert.pendingAlert.held ? () => void alert.runHeldAnyway() : undefined, runningAnyway: alert.runningAnyway } : null}
                        proposals={{ proposals: skillProposals.pinned, pendingId: skillProposals.pendingId, onDecide: skillProposals.decide }}
                        field={
                            !composerKept
                                ? null
                                : showInstallGate
                                  ? {
                                        key: 'install-gate',
                                        content: (
                                            <InstallGate
                                                agentId={agentId}
                                                agentName={agentName}
                                                apps={installApps}
                                                inProgress={!!setup?.sessionId && setup.sessionId !== sessionId}
                                                onContinue={() => setup?.sessionId && onOpenInstall?.(setup.sessionId)}
                                                disabled={status === 'streaming' || status === 'submitted'}
                                                hint={models.modelHint}
                                                modelSlot={modelSlot}
                                                onStart={() => {
                                                    if (!models.modelReady) {
                                                        models.blockSend()
                                                        return false
                                                    }
                                                    track('agent_install_started', { agent_id: agentId })
                                                    return sendMessage({ text: buildInstallMessage(setup!.prompt, agentName) })
                                                }}
                                                onSkip={() => {
                                                    track('agent_install_skipped', { agent_id: agentId })
                                                    onSetupSkipped?.()
                                                }}
                                            />
                                        ),
                                    }
                                  : {
                                        key: 'composer',
                                        content: (
                                            <>
                                                <ChatComposer ref={composerRef} uid={uid} active={active} placeholder={composerPlaceholder} uploadTarget={uploadTarget} status={status} busy={showLoader} onSend={text => sendMessage({ text })} onSent={() => onMessageSentRef.current?.()} onStop={handleStop} onUploadingChange={setUploading} queue={queue} gate={composerGate} modelSlot={modelSlot} contextSlot={contextStats && <Context usedTokens={contextStats.used} maxTokens={contextStats.max ?? modelContextWindow(contextStats.model, contextStats.provider)} usage={contextStats.usage} modelId={contextStats.model} />} textareaRef={inputRef} textareaProps={composerTextareaProps} mentionTokens={mentionTokens} commands={mentionCommands} quote={quoteReply.quote} onClearQuote={quoteReply.clear} onShowQuoteSource={quoteReply.showSource} side={side} />
                                                <ComposerSubscriptionCta open={!models.hasOwnConnection && features.aiProviders} claudePlanOffered={isClaudePlanOffered(workspace)} grokOffered={models.grokOffered} onClick={models.connectSubscription} />
                                            </>
                                        ),
                                    }
                        }
                    />
                )}
            </div>
        </FeatureRequestConversationProvider>
    )
}
