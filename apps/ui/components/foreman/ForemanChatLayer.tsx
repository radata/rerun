'use client'

import { restoreConversationAction } from '@/app/api/_actions/session.actions'
import type { UIMessage } from 'ai'
import { motion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactElement, type ReactNode, type Ref, type RefObject } from 'react'
import { OlderMessagesEdge } from '@/components/chat/OlderMessagesEdge'
import { useScrollFade } from '@rerun/ui/primitives'


import { ThreadBranch } from '@/components/agent/sheet/ThreadBranch'
import { Conversation, ConversationContent, ConversationScrollButton, type ConversationHandle } from '@/components/ai-elements/conversation'
import { mentionTokensOf } from '@/components/chat/MentionAutocomplete'
import { ChatActivityLoader } from '@/components/chat/ChatActivityLoader'
import { ChatScreen } from '@/components/chat/ChatScreen'
import { ConversationErrorNotice } from '@/components/chat/ConversationErrorNotice'
import { Skeleton } from '@/components/ui/skeleton'
import type { ReadChatFile } from '@/components/chat/AttachmentLightbox'
import type { FileAccess } from '@/components/chat/FileCard'
import { useArriveByTop } from '@/hooks/useArriveByTop'
import { useMessageTimes } from '@/hooks/useMessageTimes'
import type { ChatErrorKind } from '@/lib/chat-error'
import { HITL_CANCELLED, hitlKindOf, pendingTakeover } from '@/lib/chat-hitl'
import { summarizePendingHitl } from '@/lib/chat/hitl-cue'
import { hitlCallBefore } from '@/lib/chat/hitl-receipts'
import { FOREMAN_AGENT_ID, generalWindowOf, runUsesScreen, screenSite, type MessageFeedbackRating, type TableCard, type ThreadRow } from '@rerun/contracts'
import type { RawUrlFor } from '@/lib/files/raw-url'
import type { UploadTarget } from '@/lib/files/upload-url'
import { isEngineHitl, type PendingWidget } from '@/lib/foreman/pending-widget'
import { cn } from '@/lib/utils'
import { isSubscriptionEntitled } from '@rerun/cloud/billing'
import { useSession } from '@/supabase/session/SessionProvider'

import { isKickoffText, stripKickoff } from '@/lib/foreman/kickoff-marker'
import { useForemanName } from '@/hooks/useForemanName'

import { ForemanTeamEmptyStateSlot } from './empty-state/ForemanTeamEmptyStateSlot'
import { FloatingMessage } from './FloatingMessage'
import { ForemanActivityIndicator } from './ForemanActivityIndicator'
import { useForemanMentionAgents } from './useForemanMentionAgents'
import { EngineRequestBlock } from './widgets/EngineRequestBlock'
import { FeatureRequestConversationProvider } from '@/components/chat/feature-request/FeatureRequestConversation'
import { useForemanStore } from '@/stores/foreman.store'
import { planAgentShortcuts } from './widgets/agent-picks'
import { renderForemanWidget, type AnswerWidget, type DismissWidget } from './widgets/renderForemanWidget'
import { skillProposalRow, type ForemanSkillProposals } from './widgets/skill-proposal-row'

// Room to let a whole message dissolve rather than erase its last line.
const SCROLL_FADE = 56

/** What the column's message actions reach of the stack: where the messages are, and its follow of the end. */
export type ForemanChatLayerHandle = { root: () => HTMLElement | null; stopFollowing: () => void }

type ForemanChatLayerProps = {
    messages: UIMessage[]
    streaming?: boolean
    /** A run of its own is still held, whether or not this tab follows its stream yet: a reload reads the run before picking it up. */
    runHeld?: boolean
    /** The server conversation has arrived. Before that, an empty stack means nothing yet. */
    restored: boolean
    error?: { kind: ChatErrorKind; message: string } | null
    /** When the run of this conversation, paused on a spent plan, carries on by itself. */
    limitResumesAt?: string | null
    // What a widget answers with. Without it the widgets render read-only, which is what a
    // transcript replayed outside the live column needs.
    onWidgetAnswer?: AnswerWidget
    onWidgetDismiss?: DismissWidget
    // Its skill proposals, once its engine keeps skills of its own: a decided one is drawn where it
    // was raised.
    skillProposals?: ForemanSkillProposals
    // The widget the conversation is stopped on. An engine question is drawn after the last message;
    // any other one is already in the stack, inside the message that called it.
    pending?: PendingWidget | null
    /** Where a file joined to an engine question lands. Null when none could reach the foreman. */
    answerAttachments?: { target: UploadTarget; maxFileSize: number } | null
    onSuggestion?: (text: string) => void
    /** Writes into the composer without sending, for an empty-state action the user finishes typing. */
    onPrefill?: (text: string) => void
    onStop?: () => void
    /** Sends the failed turn's message again, offered on a transient error. */
    onRetry?: () => void
    /** Stops one delegated task of the run being streamed. Absent, the task shows no stop. */
    onStopTask?: (taskId: string) => void
    /** The row under an answer: copy, regenerate, thumbs. Only the foreman on the engine has it. */
    actions?: { onRegenerate: (messageId: string) => void; onRate?: (messageId: string, rating: MessageFeedbackRating, messageText: string) => void; ratingOf: (messageId: string) => MessageFeedbackRating | null } | null
    rawUrlFor?: RawUrlFor
    readFile?: ReadChatFile
    sharedFiles?: FileAccess
    /** Where a table it showed opens: its own card, or the workspace's knowledge base for a shared one. */
    onOpenTable?: (card: TableCard) => void
    /** Older turns (and on General, older threads) left to read above what it holds, read as the person scrolls up. */
    older?: { olderLeft: boolean; loading: boolean; failed: boolean; loaded: number; onLoad: () => void; onRetry: () => void }
    /** General's threads, each under the message it was opened after. Only General has them. */
    threads?: ThreadRow[]
    /** Where General starts while its turns and its threads are read back a page at a time: nothing older shows. */
    windowStart?: number | null
    onOpenThread?: (sessionId: string) => void
    /** A thread is on screen: the header carries the way back to General under its tabs. */
    underCrumb?: boolean
    /** Under a bar of its own (the Simple view's middle) rather than a header laid over it: the column a coworker's chat has. */
    framed?: boolean
    /** What carries the natural height of the stack, which the mobile sheet measures. */
    onStackElement?: (element: HTMLElement | null) => void
    /** The column is folded away: the welcome orb is out of sight and stops moving. */
    orbPaused?: boolean
    /** A message with its selection and its actions, as a coworker's transcript wraps it. */
    wrap?: (message: UIMessage, view: ReactElement) => ReactNode
    /** The selected message hides its own Regenerate: the bar under it holds the actions. */
    selectedId?: string | null
    handleRef?: Ref<ForemanChatLayerHandle>
    className?: string
}

/**
 * The panel's message stack. It has no background of its own: the column sits on the gutter, outside
 * the board card, so a translucent veil has nothing to let show through. It only lightened the gutter
 * into a rectangle with sharp edges, offset from the header and the composer, which have none.
 * Scrolling is that of an agent's chat: `Conversation` sticks to the bottom and renders the same
 * back-to-bottom button.
 */
export function ForemanChatLayer({ messages, older, streaming, runHeld = false, restored, error, limitResumesAt = null, onWidgetAnswer, onWidgetDismiss, skillProposals, pending = null, answerAttachments = null, onSuggestion, onPrefill, onStop, onRetry, onStopTask, actions, rawUrlFor, readFile, sharedFiles, onOpenTable, threads, windowStart = null, onOpenThread, underCrumb = false, framed = false, onStackElement, orbPaused, wrap, selectedId = null, handleRef, className }: ForemanChatLayerProps) {
    const tName = useTranslations('workspaceView.foreman')
    // A reply its message ends on is sent as the user's own message, word for word.
    const sendQuickReply = onSuggestion ? ({ text }: { text: string }) => onSuggestion(text) : undefined
    const foremanName = useForemanName()
    const tHitlCue = useTranslations('chat.hitlCue')
    const { workspace } = useSession()
    const entitled = isSubscriptionEntitled(workspace?.subscription_status)
    // `Conversation` owns its scroll container: it is fetched through its context, once mounted, so the
    // fade knows what is left above and below.
    const conversationRef = useRef<ConversationHandle | null>(null)
    const [scroller, setScroller] = useState<HTMLElement | null>(null)
    useEffect(() => {
        setScroller(conversationRef.current?.scrollRef.current ?? null)
        onStackElement?.(conversationRef.current?.contentRef.current ?? null)
    }, [onStackElement])
    const scrollMask = useScrollFade(scroller, { fadeSize: SCROLL_FADE })
    const mentionAgents = useForemanMentionAgents()
    const mentions = useMemo(() => mentionTokensOf(mentionAgents, []), [mentionAgents])
    const foremanConversationId = useForemanStore(state => state.sessionId)
    const featureRequestConversation = useMemo(() => ({ sessionId: foremanConversationId, scope: 'foreman' as const }), [foremanConversationId])
    const pendingRef = useArriveByTop(conversationRef, onWidgetAnswer && pending ? pending.toolCallId : null)
    const scrollRef = useMemo<RefObject<HTMLElement | null>>(() => ({ get current() { return conversationRef.current?.scrollRef.current ?? null } }), [])
    const engineHitl = onWidgetAnswer && pending && isEngineHitl(pending.toolName) ? pending : null
    const engineHitlKind = engineHitl && hitlKindOf(engineHitl.toolName)
    const pendingCue = useMemo(
        () => (engineHitl && engineHitlKind ? { key: engineHitl.toolCallId, summary: summarizePendingHitl(engineHitlKind, (engineHitl.input ?? {}) as Record<string, unknown>, tHitlCue), blockRef: pendingRef } : null),
        [engineHitl, engineHitlKind, pendingRef, tHitlCue]
    )
    // Its screen, as in a coworker's chat: the live view stands in for the loader while the run works
    // on it, and a browser it hands over is that screen with the takeover on it.
    const takeoverAsk = engineHitl?.toolName === 'request_takeover' ? { callId: engineHitl.toolCallId, request: pendingTakeover((engineHitl.input ?? {}) as Record<string, unknown>) } : null
    const runOnScreen = useMemo(() => runUsesScreen(messages), [messages])
    const screenShown = (!!streaming && runOnScreen) || !!takeoverAsk
    const [root, setRoot] = useState<HTMLDivElement | null>(null)
    useImperativeHandle(handleRef, () => ({ root: () => root, stopFollowing: () => conversationRef.current?.stopScroll() }), [root])
    // `null` makes the part disappear, `undefined` gives it back to its normal tool step: the engine
    // question is drawn after the last message, so it leaves the stack. The literal matters: a
    // component that renders `null` would leave an empty node in the stack.
    const renderToolPart = onWidgetAnswer
        ? (part: Parameters<typeof renderForemanWidget>[0]) => {
              if (part.toolCallId === engineHitl?.toolCallId) return null
              if (part.toolName === 'skill_propose' && skillProposals) return skillProposalRow(part.output, skillProposals)
              return renderForemanWidget(part, shortcuts)
          }
        : undefined
    // The message that starts the onboarding was not written by the user: it opens the turn on the
    // model side and has no place in the stack. It sometimes carries what the user typed on the
    // landing, though, and that must be readable: the marker is removed instead of dropping the
    // message, and only what has nothing left to display is dropped.
    const visible = messages.flatMap(message => {
        if (!message.parts.some(part => part.type === 'text' && isKickoffText((part as { text: string }).text))) return [message]
        const parts = message.parts.map(part => (part.type === 'text' ? { ...part, text: stripKickoff((part as { text: string }).text) } : part))
        const emptied = parts.every(part => part.type !== 'text' || !(part as { text: string }).text)
        return emptied ? [] : [{ ...message, parts } as UIMessage]
    })
    // All the shortcut rows of a message fit in a single card, placed at the first call.
    const shortcuts = planAgentShortcuts(visible)
    const messageTimes = useMessageTimes(visible)
    const { firstMessage, placement: threadRows } = useMemo(() => generalWindowOf(messageTimes, threads ?? [], windowStart), [messageTimes, threads, windowStart])
    const threadOwner = useMemo(() => ({ agentId: FOREMAN_AGENT_ID, agentName: tName('name', foremanName) }), [tName, foremanName])
    const threadBranches = (rows: ThreadRow[] | undefined) => rows?.map(thread => <ThreadBranch key={thread.id} thread={thread} owner={threadOwner} onOpen={() => onOpenThread?.(thread.id)} />)

    // An empty stack before the server conversation has arrived means it is still in flight: say it
    // with the shape of what is coming.
    // A General nobody spoke in yet, whose threads were all opened from "New conversation", shows them.
    const empty = visible.length === 0 && !error && threadRows.leading.length === 0
    const restoring = empty && !restored
    const activityLoader = streaming ? <ChatActivityLoader message={visible.at(-1)} indicator={<ForemanActivityIndicator />} /> : null

    // No subscription cell nor model switch: there is no Box behind the Chief of Staff, so nowhere to
    // plug a Claude or ChatGPT plan into.
    const notice = error ? <ConversationErrorNotice error={error} limitResumesAt={limitResumesAt} budget={{ preTrial: !entitled }} provider={{ onStopRun: onStop, onRetry, onRestore: onRetry && foremanConversationId ? () => void restoreConversationAction(foremanConversationId).then(restored => restored.ok && onRetry()) : undefined }} /> : null

    return (
        <FeatureRequestConversationProvider value={featureRequestConversation}>
            <div ref={setRoot} className={cn('pointer-events-auto relative w-full', className)} style={{ contain: 'paint' }}>
                <Conversation className="relative z-10 h-full" contextRef={conversationRef}>
                    {/* The fade applies to this layer and not to `Conversation`: the back-to-bottom
                        button is its sibling, anchored at the edge where the fade is strongest, and
                        it must stay sharp. The layer does not scroll, it covers exactly the window
                        of the scrolling container, so the fade stays stuck to the panel edges. */}
                    <div className="h-full" style={{ maskImage: scrollMask, WebkitMaskImage: scrollMask }}>
                        {/* `justify-end` and `min-h-full`: a two-message conversation stays stuck
                            to the composer instead of floating at the top of the panel. Under `md`
                            the sheet measures this stack to take its height, and a `min-h-full`
                            would keep it from ever shrinking: `mt-auto` sticks it to the composer,
                            and it gives way to scrolling when the stack overflows. The welcome and
                            the card header are overlays with no height of their own: the floor
                            keeps their place. That explicit floor makes the stack compressible by
                            the scroller, and the sheet measuring it would shrink a pixel per turn:
                            `shrink-0` prevents it. */}
                        <ConversationContent
                            scrollClassName="max-md:flex max-md:flex-col md:[container-type:size]"
                            className={cn(
                                framed ? 'mx-auto w-full max-w-[var(--chat-column,none)]' : cn('justify-end gap-4 px-3 pb-5 max-md:mt-auto max-md:shrink-0 md:min-h-full', underCrumb ? 'pt-[8.5rem]' : 'pt-24'),
                                'max-md:min-h-36'
                            )}
                        >
                            {restoring && <ForemanChatSkeleton still={orbPaused} />}
                            {older && <OlderMessagesEdge rootRef={scrollRef} {...older} />}
                            {!older?.olderLeft && threadBranches(threadRows.leading)}
                            {empty && !restoring ? (
                                <ForemanTeamEmptyStateSlot onSend={onSuggestion} onPrefill={onPrefill} orbPaused={orbPaused} />
                            ) : (
                                visible.flatMap((message, index) => index < firstMessage ? [] : [
                                    <FloatingMessage
                                        key={message.id}
                                        message={message}
                                        isActive={streaming && index === visible.length - 1}
                                        settled={index < visible.length - 1 || !(streaming || runHeld)}
                                        rawUrlFor={rawUrlFor}
                                        readFile={readFile}
                                        sharedFiles={sharedFiles}
                                        renderToolPart={renderToolPart}
                                        mentions={mentions}
                                        onStopTask={onStopTask}
                                        onRegenerate={(engineHitl && index === visible.length - 1) || selectedId === message.id ? undefined : actions?.onRegenerate}
                                        onRateMessage={actions?.onRate}
                                        feedbackRating={actions ? actions.ratingOf(message.id) : undefined}
                                        hitlCall={hitlCallBefore(visible, index)}
                                        showQuickReplies={index === visible.length - 1 && !streaming && !engineHitl}
                                        onSendMessage={sendQuickReply}
                                        onDraftReply={onPrefill}
                                        onOpenTable={onOpenTable}
                                        wrap={wrap}
                                    />,
                                    ...(threadBranches(threadRows.after.get(index)) ?? []),
                                ])
                            )}
                            {engineHitl && onWidgetAnswer && !takeoverAsk && (
                                <motion.div key={engineHitl.toolCallId} ref={pendingRef} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }}>
                                    <EngineRequestBlock request={engineHitl} answerAttachments={answerAttachments} onAnswer={text => onWidgetAnswer(engineHitl.toolName, engineHitl.toolCallId, text)} onDismiss={onWidgetDismiss && (() => onWidgetDismiss(engineHitl.toolCallId))} />
                                </motion.div>
                            )}
                            {screenShown && onWidgetAnswer ? (
                                <ChatScreen
                                    agentId={FOREMAN_AGENT_ID}
                                    active={!orbPaused}
                                    site={screenSite(messages, takeoverAsk?.request.url ?? null)}
                                    takeoverAsk={takeoverAsk}
                                    onTakeoverDone={summary => takeoverAsk && onWidgetAnswer(engineHitl?.toolName ?? 'request_takeover', takeoverAsk.callId, summary)}
                                    onTakeoverSkip={() => takeoverAsk && onWidgetAnswer(engineHitl?.toolName ?? 'request_takeover', takeoverAsk.callId, HITL_CANCELLED.takeover)}
                                    scroller={scroller}
                                    floatingHost={root}
                                    arriveRef={takeoverAsk ? pendingRef : undefined}
                                    fallback={activityLoader}
                                />
                            ) : (
                                activityLoader
                            )}
                            {notice}
                        </ConversationContent>
                    </div>
                    <ConversationScrollButton pending={pendingCue} />
                </Conversation>
            </div>
        </FeatureRequestConversationProvider>
    )
}

/**
 * What holds the stack while the conversation is fetched from the hub. Placed in the flow, not as an
 * overlay: the stack sticks to the composer, so the ghost bubbles take exactly the place where the
 * transcript will land, and nothing jumps on arrival. It unmounts at once, and the fade-in of
 * `FloatingMessage` carries the handoff.
 */
function ForemanChatSkeleton({ still }: { still?: boolean }) {
    return (
        <div aria-hidden className={cn('flex flex-col gap-4', still && '[&_[data-slot=skeleton]]:animate-none')}>
            <SkeletonAssistantLines widths={['w-1/2', 'w-5/6', 'w-3/4']} />
            <div className="ms-auto flex w-fit max-w-[95%] flex-col gap-2 rounded-lg bg-secondary px-4 py-3">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3.5 w-24" />
            </div>
            <SkeletonAssistantLines widths={['w-2/3', 'w-4/5']} />
        </div>
    )
}

function SkeletonAssistantLines({ widths }: { widths: string[] }) {
    return (
        <div className="flex w-full flex-col gap-2">
            {widths.map(width => (
                <Skeleton key={width} className={cn('h-3.5', width)} />
            ))}
        </div>
    )
}
