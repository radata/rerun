import { FORMER_MEMBER, QUOTE_FROM_USER, appendAttachmentsRef, authorShortName, prependQuote, generalWindowOf, generalWindowStart, feedsToExtend, authorIdOf, runUsesScreen, scrollCueOf, screenSite, buildAttachmentsRef, findPendingAlert, findPendingHitl, findUnknownPendingCall, needsHuman, paidDataSourcesByTurn, pendingTakeover, quickRepliesOf, quickReplyDraft, type AgentModels, type AgentView, type SessionStatus, classifyChatError } from '@rerun/contracts'
import { router, useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, ScrollView, StyleSheet, View } from 'react-native'
import Animated, { FadeInDown, FadeOutDown, LayoutAnimationConfig, SlideOutDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTranslations } from 'use-intl'

import { acknowledgeAlert, cancelSubRun } from '@/api/chat'
import type { Caller } from '@/api/client'
import { modelChip } from '@/api/models'
import { transcribeRecording, uploadChatFile, uploadVoiceRecording } from '@/api/uploads'
import { useAuth } from '@/auth/AuthProvider'
import { setPendingDesktopOpen } from '@/desktop/pending-open'
import * as Haptics from '@/lib/haptics'
import { LIFTS_BY_SLIDING, useKeyboardHeight, useKeyboardLift, useRaiseAtRest } from '@/lib/keyboard-height'
import { useStableCallback } from '@/lib/use-stable-callback'
import { askForPushOnce, setConversationOnScreen } from '@/notifications/push'
import { noteRender } from '@/perf/renders'
import { endTiming } from '@/perf/timing'
import type { ChatEndpoints } from '@/chat/endpoints'
import type { FileOwner } from '@/api/files'
import { useConversationDraft, useKeepDraft } from '@/chat/useConversationDraft'
import { useCoworkerChat } from '@/chat/useCoworkerChat'
import { useMessageActions } from '@/chat/useMessageActions'
import { useMessageTimes } from '@/chat/useMessageTimes'
import { useMessageFeedback } from '@/chat/useMessageFeedback'
import { useQueueFlush } from '@/chat/useQueueFlush'
import { useQueuedMessage } from '@/chat/useQueuedMessage'
import { useSideQuestion } from '@/chat/useSideQuestion'
import { useSkillProposals } from '@/chat/useSkillProposals'
import { cachedBoard } from '@/data/local-cache'
import { useMentionComputers } from '@/data/useMentionComputers'
import { useCoworkerSkills } from '@/data/useCoworkerSkills'
import { useMentionMembers } from '@/data/useMentionMembers'
import { foremanLabel, useChiefOfStaff, useForemanName } from '@/data/useForemanName'
import { useMemberProfiles } from '@/data/useMemberProfiles'
import { useWorkspaceAgents } from '@/data/useWorkspaceAgents'
import { CHAT_COLUMN_MAX_WIDTH } from '@/components/layout/split'
import { AppText } from '@/components/ui/AppText'
import { moodOf } from '@/components/ui/CoworkerAvatar'
import { PillButton } from '@/components/ui/PillButton'
import { spacing } from '@/theme/tokens'

import { uploadAttachments, type ComposerAttachment } from './attachments'
import { PinnedSkillProposal } from './cards/SkillProposalRow'
import { CHAT_HEADER_HEIGHT } from './ChatHeader'
import { Composer, type ComposerHandle } from './Composer'
import { useChatMachineGate } from './MachineComposerNotice'
import { EditingBanner } from './EditingBanner'
import { ErrorCard, errorCardActions } from './ErrorCard'
import { LimitPauseDivider } from './LimitPauseDivider'
import { ConversationSkeleton } from './ConversationSkeleton'
import { CoworkerEmptyState, ForemanEmptyState } from './EmptyStates'
import type { StartedBy } from './origins/StartedByBanner'
import type { VoiceSender } from './useVoiceMessage'
import { AlertWidget } from './hitl/AlertWidget'
import { HitlBlock, UnknownCallBlock } from './hitl/HitlBlock'
import { LinkAuthorScope } from './link-origin'
import { MentionsReadOnScreen } from './MentionsReadOnScreen'
import { PendingHitlPill } from './hitl/PendingHitlPill'
import { QueuedMessagePill } from './QueuedMessagePill'
import { RISE_IN, ScrollToEndButton, SINK_OUT } from './ScrollToEndButton'
import { replacesComposer } from './hitl/registry'
import { HITL_WIDGETS } from './hitl/widgets'
import { foremanMention, mentionAgentsOf, type MentionPeople, type MentionTrigger } from './mentions'
import { SideQuestionCard, SideQuestionStrip } from './SideQuestionCard'
import { runPhase, stepGroupShowsActivity } from './run-phase'
import { RunStatus } from './RunStatus'
import { ChatScreen } from './screen/ChatScreen'
import { FloatingScreen, ScreenMirror } from './screen/FloatingScreen'
import { useScreenInThread } from './screen/useScreenInThread'
import { useTakeoverRequest } from './screen/useTakeoverRequest'
import { Suggestions } from './Suggestions'
import type { GeneralThreadFeed } from './threads/useGeneralThreads'
import { Transcript } from './Transcript'
import { QuoteBanner, QuoteReplyContext, useQuoteReply, type QuoteSide } from './QuoteReply'
import { useTranscriptWindow } from './transcript-window'
import { transcriptScrollProps } from './transcript-scroll'
import { useReadAbove } from './useReadAbove'
import { BLUR_ABOVE_FOOTER, useThreadScroll } from './useThreadScroll'

// The Chief of Staff has no skill of its own: `/` is not one of its symbols.
const FOREMAN_MENTION_TRIGGERS: readonly MentionTrigger[] = ['@', '#']
// A stretch of earlier messages drawn above the one on screen leaves it where it was.
const KEEP_PLACE_ABOVE = { minIndexForVisible: 0 }

export type ChatCoworker = { id: string; kind: 'coworker' | 'foreman'; name: string; role: string; status: AgentView['agent']['status'] }

type ConversationPaneProps = {
    coworker: ChatCoworker
    // Called once per page: a new conversation is named by its first send.
    makeEndpoints: () => ChatEndpoints
    initialSessionId: string | null
    onSessionCreated: (sessionId: string) => void
    models: AgentModels | null
    // What the hub says the conversation waits on. A call the app cannot name is one to answer only
    // when the session waits on a human; a notification is pinned until read.
    status: SessionStatus | null
    // When the run, paused on a spent plan with no backup to take over, carries on by itself.
    limitResumesAt?: string | null
    // The version of the conversation in a list the hub just sent: a transcript kept at it is current.
    updatedAt?: string | null
    onStatusChange: () => void
    // A run that ends moves the plan's limits: the rings of the model chip follow, as on the web.
    onRunFinished?: () => void
    // Where the conversation opens on the web, which draws every block.
    webUrl: string
    // The coworker that opened this conversation on this one, when it was not a person.
    startedBy?: StartedBy | null
    // Sent once the conversation's history is in, the text someone asked from the search.
    initialMessage?: string
    // False where the machine would refuse the upload: the Foreman of a box that predates its files.
    canAttach?: boolean
    // General only: the coworker's threads, each hung under the message it was opened after, read a page
    // at a time like the messages.
    threadFeed?: GeneralThreadFeed
    onOpenThread?: (sessionId: string) => void
    // Floats over the composer.
    aboveComposer?: ReactNode
    // The message a teammate mentioned the person in: the conversation opens scrolled to it.
    focusMessageId?: string
}

// One conversation on screen: the transcript, what waits on an answer, and the composer.
// The links of every message here open with the coworker who wrote them under the page.
export function ConversationPane(props: ConversationPaneProps) {
    return (
        <LinkAuthorScope author={props.coworker}>
            <ConversationPaneBody {...props} />
        </LinkAuthorScope>
    )
}

function ConversationPaneBody({ coworker, makeEndpoints, initialSessionId, onSessionCreated, models, status, limitResumesAt = null, updatedAt = null, onStatusChange, onRunFinished, webUrl, startedBy = null, initialMessage, canAttach = true, threadFeed, onOpenThread, aboveComposer, focusMessageId }: ConversationPaneProps) {
    noteRender('ConversationPane')
    const { session, me } = useAuth()
    const caller = session && me ? { accessToken: session.access_token, workspaceId: me.workspace.id } : null
    const insets = useSafeAreaInsets()
    const t = useTranslations('mobileChat.pane')
    const tc = useTranslations('mobileCommon.errors')
    const tComposer = useTranslations('mobileChat.composer')
    const tQuote = useTranslations('mobileChat.quote')
    const tSide = useTranslations('mobileChat.side')
    // Covered by another screen (a thread pushed on its General, a sheet, the coworker's screen opened
    // full size), the conversation is off screen: it lets go of the live screen, as the web hides its
    // thumbnail, marks nothing as seen, and reads its transcript again on the way back if it moved.
    const [focused, setFocused] = useState(true)
    useFocusEffect(
        useCallback(() => {
            setFocused(true)
            return () => setFocused(false)
        }, [])
    )
    const [endpoints] = useState(makeEndpoints)
    // A message the engine refused while a run held the conversation waits behind it, as on the web:
    // first in line when it came from the queue, behind what already waits when it was typed. And
    // whatever waits follows each run a send starts.
    const queueRef = useRef<ReturnType<typeof useQueuedMessage> | null>(null)
    const queuedSendRef = useRef(false)
    const chat = useCoworkerChat({
        endpoints,
        initialSessionId,
        knownUpdatedAt: updatedAt,
        onScreen: focused,
        seekId: focusMessageId,
        onSessionCreated,
        onRefused: (text, behindRunId) => queueRef.current?.enqueue(text, behindRunId, { front: queuedSendRef.current }),
        onRunStarted: runId => {
            if (queueRef.current?.queue.length) queueRef.current.rebind(runId)
        },
    })
    const queue = useQueuedMessage(`${coworker.id}-${chat.sessionId ?? 'new'}`)
    const side = useSideQuestion(caller, { kind: coworker.kind, agentId: coworker.id }, chat.sessionId)
    const proposals = useSkillProposals(coworker.kind === 'coworker' ? chat.sessionId : null, chat.busy)
    // A decision lifts the wait the proposal raised on the session, as on the web.
    const statusChanged = useStableCallback(onStatusChange)
    const runFinished = useStableCallback(() => onRunFinished?.())
    const wasBusy = useRef(chat.busy)
    useEffect(() => {
        if (wasBusy.current && !chat.busy && !chat.error) runFinished()
        wasBusy.current = chat.busy
    }, [chat.busy, chat.error, runFinished])
    const { proposals: proposalsById, pinned: pinnedProposals, pinnedIds, pendingId: pendingProposalId, decide: decideProposal } = proposals
    const skillProposals = useMemo(() => ({ proposals: proposalsById, pinned: pinnedProposals, pinnedIds, pendingId: pendingProposalId, decide: (proposalId: string, decision: 'accept' | 'dismiss') => decideProposal(proposalId, decision).then(statusChanged) }), [proposalsById, pinnedProposals, pinnedIds, pendingProposalId, decideProposal, statusChanged])
    const feedback = useMessageFeedback(chat.sessionId, coworker.kind === 'foreman' ? 'foreman' : 'agent')
    queueRef.current = queue
    const [draft, setDraft, keptDraft] = useConversationDraft(me?.workspace.id, coworker.id, chat.sessionId ?? (threadFeed ? 'general' : 'new'))
    const composer = useRef<ComposerHandle>(null)
    const machine = useChatMachineGate()
    const [attachments, setAttachments] = useState<ComposerAttachment[]>([])
    const [uploading, setUploading] = useState(false)
    const [footerHeight, setFooterHeight] = useState(0)
    const thread = useThreadScroll({ initialSessionId, sessionId: chat.sessionId, history: chat.history, messageCount: chat.messages.length, focusMessageId, topInset: insets.top, footerHeight })
    const { scroll, stick } = thread

    const keyboard = useKeyboardHeight()
    const keyboardRaise = useRaiseAtRest(insets.bottom)

    const lastAssistant = chat.messages.findLastIndex(message => message.role === 'assistant')
    const messageTimes = useMessageTimes(chat.messages)
    // General reads its messages and its threads a page at a time each, and shows nothing older than the
    // feed that has read the least far back: the messages above wait for the threads of their time.
    const feeds = useMemo(() => (threadFeed ? [{ oldest: messageTimes[0] ?? null, olderLeft: chat.olderLeft }, { oldest: threadFeed.threads.at(-1)?.createdAt ?? null, olderLeft: threadFeed.olderLeft }] : null), [threadFeed, messageTimes, chat.olderLeft])
    const windowStart = feeds ? generalWindowStart(feeds) : null
    const generalWindow = useMemo(() => generalWindowOf(messageTimes, threadFeed?.threads ?? [], windowStart), [messageTimes, threadFeed?.threads, windowStart])
    const { firstMessage } = generalWindow
    const shownMessages = useMemo(() => (firstMessage > 0 ? chat.messages.slice(firstMessage) : chat.messages), [chat.messages, firstMessage])
    const threadRows = useMemo(() => ({ leading: generalWindow.placement.leading, after: new Map([...generalWindow.placement.after].map(([index, rows]) => [index - firstMessage, rows])) }), [generalWindow, firstMessage])
    const loadingOlder = chat.loadingOlder || !!threadFeed?.loadingOlder
    const readOlder = () => {
        if (!feeds) return void chat.loadOlder()
        const [readMessages, readThreads] = feedsToExtend(feeds)
        if (readMessages) void chat.loadOlder()
        if (readThreads) void threadFeed?.loadOlder()
    }
    const openThread = useStableCallback((sessionId: string) => onOpenThread?.(sessionId))
    const isForeman = coworker.kind === 'foreman'
    // The Foreman is the person's own assistant: nobody else writes there, so nothing is signed.
    const authorIds = isForeman ? [] : [...new Set(chat.messages.flatMap(message => authorIdOf(message) ?? []))]
    const profileOf = useMemberProfiles(authorIds)
    const authorOf = useCallback((authorId: string) => (isForeman ? undefined : profileOf(authorId)), [isForeman, profileOf])
    const startedByName = startedBy?.name
    const startedByAgentId = startedBy?.agentId ?? null
    const banner = useMemo(() => (startedByName ? { agentId: startedByAgentId, name: startedByName } : null), [startedByAgentId, startedByName])
    const ownerKey = JSON.stringify(endpoints.fileOwner(chat.sessionId))
    const fileOwner = useMemo(() => JSON.parse(ownerKey) as FileOwner, [ownerKey])
    const transcriptWindow = useTranscriptWindow(shownMessages)
    const above = useReadAbove(chat.sessionId, () => {
        if (transcriptWindow.hasEarlier) transcriptWindow.showEarlier()
        else if (chat.olderLeft || threadFeed?.olderLeft) readOlder()
    })
    const [dismissedCallId, setDismissedCallId] = useState<string | null>(null)
    // A live call never reads `idle` (it goes `working`, then `awaiting_*`): an idle session is one whose
    // block was closed, and it stays closed across a reload, as on the web.
    // A transcript kept from the last visit may hold a question answered since, on the web or by a
    // teammate: what acts on the run waits for the hub's own copy.
    const settled = chat.fresh && !chat.busy && !chat.error
    const pending = !settled || status === 'idle' ? null : findPendingHitl(chat.messages, dismissedCallId)
    const composerReplaced = replacesComposer(pending, HITL_WIDGETS)
    // A request to the Rerun team is sent from its card: the composer under it stays the plain one.
    const answersBlock = pending !== null && pending.kind !== 'feature'
    // Scrolled up past the whole block: the cue says what waits down the thread, as on the web.
    const blockOutOfSight = pending !== null && thread.blockHeight > 0 && thread.pastBlock
    const [acknowledged, setAcknowledged] = useState<string | null>(null)
    const waitingOnHuman = status !== null && status !== 'error' && needsHuman(status)
    const pendingAlert = status === 'awaiting_ack' && settled ? findPendingAlert(chat.messages) : null
    const alert = pendingAlert && (pendingAlert.toolCallId ?? pendingAlert.message) !== acknowledged ? pendingAlert : null
    const unknownCall = pending || alert || !settled || !waitingOnHuman ? null : findUnknownPendingCall(chat.messages)
    const replies = !settled || pending || unknownCall || lastAssistant < 0 || lastAssistant !== chat.messages.length - 1 ? [] : quickRepliesOf(chat.messages[lastAssistant])
    // A General with no message yet but threads already opened shows them, not the empty state, as on the web.
    const empty = chat.history === 'ready' && chat.messages.length === 0 && !chat.busy && threadRows.leading.length === 0
    // The empty state is centered in the room the keyboard leaves: it is not slid under the header.
    const lift = useKeyboardLift(keyboard.height, insets.bottom, !empty)
    const raisedAtRest = empty ? 0 : keyboardRaise
    // A takeover the app can draw is asked on the screen it is about, not in a block of its own.
    const takeoverPending = pending?.kind === 'takeover' && composerReplaced ? pending : null
    const runOnScreen = useMemo(() => runUsesScreen(chat.messages), [chat.messages])
    const paidSourcesByTurn = useMemo(() => paidDataSourcesByTurn(chat.messages), [chat.messages])
    // The live screen stands in for the run's status while the run works on it.
    const screenShown = chat.history === 'ready' && ((chat.busy && runOnScreen) || !!takeoverPending)
    const liveScreen = useScreenInThread({ agentId: coworker.id, shown: screenShown, takeover: !!takeoverPending, focused, raisedAtRest, topInset: insets.top, footerHeight })
    const { screen } = liveScreen
    const phase = runPhase(chat.status, chat.messages.at(-1))

    const sessionId = chat.sessionId
    useEffect(() => {
        if (focused && chat.fresh) endTiming('chat fresh', `${chat.messages.length} messages`)
    }, [focused, chat.fresh, chat.messages.length])
    useEffect(() => {
        if (!focused) return
        setConversationOnScreen(sessionId)
        return () => setConversationOnScreen(null)
    }, [sessionId, focused])

    // While a run holds the conversation, what the person sends waits behind it and leaves on its
    // own once the run ends, the web's queue.
    const send = (text: string, files?: Parameters<typeof chat.send>[1]) => {
        stick(true)
        if (chat.busy) {
            queue.enqueue(text, chat.activeRunId())
            return
        }
        queuedSendRef.current = false
        return chat.send(text, files)
    }

    const takeover = useTakeoverRequest(coworker.id, coworker.name, takeoverPending, text => send(text))
    const takeControl = () => {
        if (takeover) return takeover.onOpen()
        setPendingDesktopOpen({ agentId: coworker.id, name: coworker.name })
        router.push({ pathname: '/desktop', params: { agent: coworker.id } })
    }

    // A run the hub could not stop goes on on the machine: the chat follows it again and says so.
    const stopRun = async () => {
        if (!(await chat.stop())) Alert.alert(t('stopRunFailed'), tc('tryAgainShortly'))
    }
    const followQueued = useStableCallback(() => stick(true))
    const { queued, stopping, sendNow: sendQueuedNow } = useQueueFlush({ queue, chat, status, draft, setDraft, uploading, queuedSendRef, onFlush: followQueued, stopRun })

    const askedRef = useRef(false)
    useEffect(() => {
        if (!initialMessage || askedRef.current || chat.history !== 'ready') return
        askedRef.current = true
        send(initialMessage)
    })

    const cue = scrollCueOf({ pending: pending !== null, pendingInView: !blockOutOfSight, atBottom: thread.atBottom })

    // A reply that announces a value the user still has to type is finished in the composer, as on the web.
    const pickReply = (reply: string) => {
        const draftReply = quickReplyDraft(reply)
        if (!draftReply) return void submit(reply)
        setDraft(draftReply)
        composer.current?.focus()
    }

    // Photos go to the coworker's folder first; the message then names their paths, as on the web, and
    // shows them from the phone until the transcript comes back.
    const sendWithAttachments = async (caller: Caller, text: string) => {
        const { paths, files } = await uploadAttachments(caller, coworker.id, attachments)
        setAttachments([])
        setQuote(null)
        send(prependQuote(appendAttachmentsRef(text, buildAttachmentsRef(paths)), quote), files)
    }

    const submit = async (text: string) => {
        const message = text.trim()
        if (messageActions.editingId) {
            if (message && (await messageActions.sendEdit(message))) setDraft(keptDraft?.read() ?? '')
            return
        }
        if (side.mode) {
            if (!message) return
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
            setDraft('')
            side.ask(message)
            return
        }
        if (!message && attachments.length === 0 && !quote) return
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
        if (caller) askForPushOnce(caller).catch(() => {})
        if (attachments.length === 0 || !caller) {
            setDraft('')
            setQuote(null)
            send(prependQuote(message, quote))
            return
        }
        setUploading(true)
        try {
            await sendWithAttachments(caller, message)
            setDraft('')
        } catch {
            Alert.alert(t('attachFailed'), tc('tryAgainShortly'))
        } finally {
            setUploading(false)
        }
    }

    // A voice message carries the attachments picked before it, their marker after its own, as on the web.
    // A throw keeps the recording for a retry.
    const voice: VoiceSender | undefined = caller
        ? {
              upload: uri => uploadVoiceRecording(caller, endpoints.fileOwner(chat.sessionId), uri),
              transcribe: uri => transcribeRecording(caller, uri),
              send: async text => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
                  askForPushOnce(caller).catch(() => {})
                  if (attachments.length === 0) {
                      setQuote(null)
                      send(prependQuote(text, quote))
                      return
                  }
                  await sendWithAttachments(caller, text)
              },
          }
        : undefined

    const model = modelChip(models, label => t('defaultModel', { model: label }))

    const skills = useCoworkerSkills(isForeman ? null : coworker.id)
    const mentionComputers = useMentionComputers()
    const workspaceAgents = useWorkspaceAgents()
    const boxes = me ? (cachedBoard(me.workspace.id).read()?.boxes ?? []) : []
    const [foremanName, chiefOfStaff] = [useForemanName(), useChiefOfStaff()]
    const coworkerMentions = workspaceAgents ? mentionAgentsOf(workspaceAgents, boxes, isForeman ? null : coworker.id) : null
    const mentionAgents = coworkerMentions && !isForeman && chiefOfStaff ? [foremanMention(foremanLabel(foremanName)), ...coworkerMentions] : coworkerMentions
    const mentionMembers = useMentionMembers(isForeman ? null : coworker.id)
    const coworkerBoxId = workspaceAgents?.find(agent => agent.id === coworker.id)?.spaceId
    const selfId = me?.user.id ?? null
    const mentionPeople: MentionPeople | null = mentionMembers.some(member => member.id !== selfId) ? { members: mentionMembers, boxName: boxes.find(box => box.id === coworkerBoxId)?.name ?? '', selfId } : null
    const errorActions = errorCardActions(coworker.id, models, 'chat')
    // Paused on its plan: the line stands for the limit, whether the chat saw the run stop or opened afterwards.
    const limitPaused = !!limitResumesAt && !chat.busy && (!chat.error || classifyChatError(chat.error.message) === 'usage_limit')
    // The pause lifted: the engine carries the run on, which the chat follows instead of the limit. A
    // pause that ended on the limit after all leaves the conversation in error, and the card stays.
    const pausedUntil = useRef(limitResumesAt)
    const followResumedRun = useEffectEvent(() => {
        chat.clearError()
        chat.retry()
    })
    useEffect(() => {
        const wasPaused = pausedUntil.current
        pausedUntil.current = limitResumesAt
        if (wasPaused && !limitResumesAt && status !== 'error') followResumedRun()
    }, [limitResumesAt, status])
    const openModel = errorActions.onSwitchModel
    const stopTask = useStableCallback((taskId: string) => {
        const runId = chat.activeRunId()
        if (caller && runId) cancelSubRun(caller, coworker.id, runId, taskId).catch(() => Alert.alert(t('stopTaskFailed'), tc('tryAgainShortly')))
    })
    // A passage of the person is theirs; one of another member of a shared conversation is named.
    const quotedAuthorOf = (side: QuoteSide, messageId: string) => {
        if (side === 'assistant') return coworker.name
        const message = chat.messages.find(item => item.id === messageId)
        const authorId = message ? authorIdOf(message) : undefined
        if (!authorId || authorId === me?.user.id) return QUOTE_FROM_USER
        return authorShortName(authorOf(authorId) ?? FORMER_MEMBER)
    }
    const { quote, setQuote, showSource: showQuoteSource, replyTo, context: quoteReply } = useQuoteReply({ enabled: !isForeman, sessionId: chat.sessionId, authorOf: quotedAuthorOf, scroll, scrollOffset: thread.scrollOffset, onLeaveEnd: () => stick(false), focusComposer: () => composer.current?.focus() })
    const messageActions = useMessageActions({
        chat,
        caller,
        endpoints,
        agentId: coworker.id,
        coworkerName: coworker.name,
        onEdit: text => {
            setDraft(text)
            composer.current?.focus()
        },
        replyTo,
    })
    const cancelEdit = () => {
        messageActions.cancelEdit()
        setDraft(keptDraft?.read() ?? '')
    }
    useKeepDraft(keptDraft, draft, messageActions.editingId !== null)
    // A coworker's reply asked again replaces it in the engine; the Chief of Staff's route only appends.
    const regenerate = useStableCallback(() => {
        const lastReply = chat.messages.findLast(message => message.role === 'assistant')
        if (isForeman || !lastReply) return void chat.regenerate()
        void messageActions.regenerateReply(lastReply.id)
    })
    const transcript = { messages: shownMessages, busy: chat.busy, agentId: isForeman ? null : coworker.id, coworkerName: coworker.name, fileOwner, hiddenCallId: alert?.toolCallId ?? null, skillProposals, onStopTask: stopTask, onRegenerate: pending ? undefined : regenerate, ratingOf: feedback.ratingOf, onRate: feedback.rate, paidSourcesByTurn, authorOf, startedBy: banner, threadRows, onOpenThread: openThread, onMessageActions: isForeman ? undefined : messageActions.open, focusMessageId, focusRef: thread.focusRef }
    const placeholder = answersBlock || unknownCall ? t('answerPlaceholder', { name: coworker.name }) : side.mode ? tSide('placeholder', { name: coworker.name }) : quote ? tQuote('placeholder') : tComposer(isForeman ? 'placeholderNoSkill' : 'placeholder')

    const timeChatOpen = () => {
        if (focused && chat.history === 'ready') endTiming('chat open', `${chat.messages.length} messages, ${chat.fresh ? 'from the hub' : 'kept on the phone'}`)
    }

    return (
        <QuoteReplyContext value={quoteReply}>
            <Animated.View style={[{ flex: 1, paddingBottom: LIFTS_BY_SLIDING ? insets.bottom : 0 }, lift]}>
                <View style={{ flex: 1, justifyContent: 'flex-end' }}>
                    <ScrollView
                        ref={scroll}
                        testID="conversation-thread"
                        style={StyleSheet.absoluteFill}
                        contentInset={{ top: raisedAtRest }}
                        scrollIndicatorInsets={{ top: raisedAtRest, bottom: footerHeight }}
                        keyboardDismissMode="interactive"
                        keyboardShouldPersistTaps="handled"
                        scrollEventThrottle={64}
                        maintainVisibleContentPosition={KEEP_PLACE_ABOVE}
                        {...transcriptScrollProps({ thread, above, liveScreen, readsAbove: chat.history === 'ready' && !loadingOlder, onContentSize: timeChatOpen })}
                        contentContainerStyle={{ flexGrow: 1, justifyContent: empty ? 'center' : 'flex-end', width: '100%', maxWidth: CHAT_COLUMN_MAX_WIDTH, alignSelf: 'center', paddingTop: insets.top + CHAT_HEADER_HEIGHT + spacing.lg, paddingBottom: footerHeight + BLUR_ABOVE_FOOTER, paddingHorizontal: spacing.xl - 4 }}
                    >
                        {chat.history === 'loading' && <ConversationSkeleton />}
                        {chat.history === 'error' && (
                            <View style={{ alignItems: 'center', gap: spacing.md }}>
                                <AppText variant="callout" tone="muted">
                                    {t('loadFailed')}
                                </AppText>
                                <PillButton label={t('retry')} variant="secondary" onPress={chat.retry} />
                            </View>
                        )}
                        {empty && (isForeman ? <ForemanEmptyState compact={keyboardRaise > 0} onSend={submit} onPrefill={setDraft} /> : <CoworkerEmptyState agentId={coworker.id} mood={moodOf(coworker.status)} asleep={coworker.status === 'offline'} onSend={submit} />)}
                        {chat.history === 'ready' && !empty && (
                            // The transcript a conversation opens on is already there; the first bubble of a
                            // new conversation, sent as the list appears, still rises.
                            <LayoutAnimationConfig skipEntering={!chat.busy}>
                                {loadingOlder && !transcriptWindow.hasEarlier && (
                                    <View style={{ marginBottom: spacing.xl }}>
                                        <ConversationSkeleton />
                                    </View>
                                )}
                                {transcriptWindow.earlier.map(range => (
                                    <View key={range.key} style={{ gap: spacing.xl, marginBottom: spacing.xl }}>
                                        <Transcript {...transcript} from={range.from} to={range.to} />
                                    </View>
                                ))}
                                <View key="recent" style={{ gap: spacing.xl }} onLayout={event => liveScreen.onThreadTop(event.nativeEvent.layout.y)}>
                                    {transcriptWindow.recent ? <Transcript {...transcript} from={transcriptWindow.recent.from} to={transcriptWindow.recent.to} /> : threadRows.leading.length > 0 && <Transcript {...transcript} from={0} to={0} />}
                                    {pending && !takeoverPending && (
                                        <Animated.View key={pending.toolCallId} entering={FadeInDown.duration(280)} onLayout={event => thread.measureBlock(event.nativeEvent.layout.height)}>
                                            <HitlBlock
                                                pending={pending}
                                                conversation={{ sessionId: chat.sessionId, scope: isForeman ? 'foreman' : 'agent' }}
                                                agentId={coworker.id}
                                                coworkerName={coworker.name}
                                                webUrl={webUrl}
                                                upload={canAttach && caller ? attachment => uploadChatFile(caller, coworker.id, attachment.uri, attachment.name) : undefined}
                                                transcribe={caller ? uri => transcribeRecording(caller, uri) : undefined}
                                                onAnswer={text => send(text)}
                                                onDismiss={() => {
                                                    setDismissedCallId(pending.toolCallId)
                                                    void stopRun()
                                                }}
                                            />
                                        </Animated.View>
                                    )}
                                    {liveScreen.inThread && (
                                        <Animated.View
                                            entering={FadeInDown.duration(280)}
                                            onLayout={event => {
                                                const { y, height } = event.nativeEvent.layout
                                                liveScreen.onBox({ y, height })
                                                if (takeoverPending) thread.measureBlock(height)
                                            }}
                                        >
                                            <ChatScreen status={screen.status} uri={screen.uri} onMessage={screen.onMessage} attachWebView={screen.attachWebView} site={screenSite(chat.messages, takeoverPending ? (pendingTakeover(takeoverPending.input).url ?? null) : null)} takeover={takeover} onTakeControl={takeControl} />
                                        </Animated.View>
                                    )}
                                    {unknownCall && <UnknownCallBlock call={unknownCall} coworkerName={coworker.name} webUrl={webUrl} />}
                                    {limitPaused ? <LimitPauseDivider message={chat.error?.message} resumesAt={limitResumesAt!} onSwitchModel={errorActions.onSwitchModel} /> : chat.error && <ErrorCard message={chat.error.message} onRetry={chat.regenerate} {...errorActions} />}
                                    {chat.busy && !liveScreen.inThread && !stepGroupShowsActivity(chat.messages.at(-1)) && <RunStatus coworker={coworker} phase={phase} />}
                                </View>
                            </LayoutAnimationConfig>
                        )}
                    </ScrollView>
                    {liveScreen.floating && (
                        <FloatingScreen top={insets.top + CHAT_HEADER_HEIGHT + spacing.xs} label={takeover ? t('openBrowser') : t('takeControl')} onTakeControl={takeControl}>
                            <ScreenMirror frames={screen.frames} />
                        </FloatingScreen>
                    )}
                    {cue === 'pill' && pending && (
                        <Animated.View key="pill" entering={RISE_IN} exiting={SINK_OUT} style={{ position: 'absolute', bottom: footerHeight + spacing.md, left: spacing.lg, right: spacing.lg, alignItems: 'center' }} pointerEvents="box-none">
                            <PendingHitlPill kind={pending.kind} input={pending.input} onJump={thread.jumpToBlock} />
                        </Animated.View>
                    )}
                    {cue === 'arrow' && !chat.error && chat.history === 'ready' && (
                        <Animated.View key="arrow" entering={RISE_IN} exiting={SINK_OUT} style={{ position: 'absolute', bottom: footerHeight + spacing.md, left: 0, right: 0, alignItems: 'center' }} pointerEvents="box-none">
                            <ScrollToEndButton onPress={thread.followEnd} />
                        </Animated.View>
                    )}

                    <View onLayout={event => setFooterHeight(event.nativeEvent.layout.height)} style={{ gap: spacing.md, width: '100%', maxWidth: CHAT_COLUMN_MAX_WIDTH, alignSelf: 'center', paddingTop: composerReplaced && !alert ? 0 : spacing.sm }}>
                        {alert && (
                            <Animated.View entering={FadeInDown.duration(280)} exiting={FadeOutDown.duration(280)} style={{ paddingHorizontal: spacing.md }}>
                                <AlertWidget
                                    message={alert.message}
                                    onAcknowledge={async () => {
                                        if (!caller || !chat.sessionId) return
                                        await acknowledgeAlert(caller, chat.sessionId)
                                        setAcknowledged(alert.toolCallId ?? alert.message)
                                        onStatusChange()
                                    }}
                                />
                            </Animated.View>
                        )}
                        {skillProposals.pinned.map(proposal => (
                            <Animated.View key={proposal.id} entering={FadeInDown.duration(280)} exiting={FadeOutDown.duration(280)} style={{ paddingHorizontal: spacing.md }}>
                                <PinnedSkillProposal proposal={proposal} pending={skillProposals.pendingId === proposal.id} onDecide={skillProposals.decide} />
                            </Animated.View>
                        ))}
                        {aboveComposer}
                        {machine.notice}
                        {replies.length > 0 && !draft && !queued && <Suggestions items={replies} onPick={pickReply} />}
                        {side.current && (
                            <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(200)} style={{ paddingHorizontal: spacing.md }}>
                                <SideQuestionCard side={side.current} name={coworker.name} onClose={side.close} />
                            </Animated.View>
                        )}
                        {queued && (
                            <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(200)} style={{ paddingHorizontal: spacing.md }}>
                                <QueuedMessagePill items={queue.queue} busy={chat.busy} pending={stopping} onSendNow={sendQueuedNow} onRemove={queue.remove} onClear={queue.clear} />
                            </Animated.View>
                        )}
                        {/* The composer's glass goes blank under a parent below full opacity, and when it is laid while
                            moving: it comes back in place once a block is answered, and only leaves with a slide. */}
                        {messageActions.editingId && <EditingBanner onCancel={cancelEdit} />}
                        {quote && !messageActions.editingId && !composerReplaced && <QuoteBanner quote={quote} onShowSource={() => showQuoteSource(quote)} onRemove={() => setQuote(null)} />}
                        {side.mode && !composerReplaced && (
                            <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(200)} style={{ paddingHorizontal: spacing.md }}>
                                <SideQuestionStrip name={coworker.name} onExit={side.exit} />
                            </Animated.View>
                        )}
                        <MentionsReadOnScreen sessionId={chat.sessionId} shown={focused && chat.history === 'ready'} />
                        {!composerReplaced && (
                            <Animated.View exiting={SlideOutDown.duration(280)} style={{ paddingHorizontal: spacing.md }}>
                                <Composer ref={composer} value={draft} onChangeText={setDraft} attachments={attachments} onAttachmentsChange={setAttachments} skills={skills} mentionAgents={mentionAgents} mentionComputers={mentionComputers} mentionPeople={mentionPeople} triggers={isForeman ? FOREMAN_MENTION_TRIGGERS : undefined} onSend={() => submit(draft)} onStop={stopRun} running={chat.busy || uploading} placeholder={placeholder} model={model} onOpenModel={openModel} modelOf={{ agentId: coworker.id, name: coworker.name }} canAttach={canAttach && !answersBlock} voice={voice} autoFocus={!initialSessionId} side={messageActions.editingId ? undefined : side} sendDisabled={machine.sendBlocked} />
                            </Animated.View>
                        )}
                    </View>
                </View>
            </Animated.View>
        </QuoteReplyContext>
    )
}

