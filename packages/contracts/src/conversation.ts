import { z } from 'zod'

import { sessionSourceSchema, type SessionSource } from './session.js'

export const sessionStatusSchema = z.enum(['idle', 'working', 'error', 'waiting_human', 'awaiting_question', 'awaiting_approval', 'awaiting_connector', 'awaiting_ack'])
export type SessionStatus = z.infer<typeof sessionStatusSchema>

// A conversation nobody can move forward without a human. Shared so the web's To handle list and
// the app's cannot drift apart. Wider than the `pending` badge of an agent row, which leaves out
// `error` because the row says "Error" on its own.
export const ATTENTION_STATUSES = ['error', 'waiting_human', 'awaiting_question', 'awaiting_approval', 'awaiting_connector', 'awaiting_ack'] as const satisfies readonly SessionStatus[]

const attentionStatuses: ReadonlySet<string> = new Set(ATTENTION_STATUSES)

export function needsHuman(status: SessionStatus): boolean {
    return attentionStatuses.has(status)
}

// The requests a coworker is stopped on, as opposed to the news it only leaves behind.
export const NEEDS_YOU_STATUSES = ['awaiting_question', 'awaiting_approval', 'awaiting_connector', 'waiting_human'] as const satisfies readonly SessionStatus[]

const needsYouStatuses: ReadonlySet<string> = new Set(NEEDS_YOU_STATUSES)

// Takes any status: an inbox row also carries `done`, which no session has.
export function needsYou(status: string): boolean {
    return needsYouStatuses.has(status)
}

export const sessionOutcomeSchema = z.enum(['done', 'nothing', 'failed'])
export type SessionOutcome = z.infer<typeof sessionOutcomeSchema>

// A coworker has one `general` conversation; every other one is a `thread` of it, placed in General
// by the time it was opened.
export const sessionKindSchema = z.enum(['general', 'thread'])
export type SessionKind = z.infer<typeof sessionKindSchema>

export const conversationSchema = z.object({
    // Null for a conversation another agent opened on this one's engine: it has no hub row until
    // it is adopted, and cannot be opened before that.
    id: z.string().nullable(),
    agentId: z.string(),
    engineSessionId: z.string(),
    title: z.string(),
    status: sessionStatusSchema,
    source: sessionSourceSchema,
    updatedAt: z.string(),
    // Optional for a hub older than it: the app then names the coworker without drawing it.
    originAgentId: z.string().nullable().optional(),
    originAgentName: z.string().nullable(),
    // Optional for a hub older than them. `unseen`: a run finished after the caller last opened it.
    // `ask`: what the coworker waits on, for a status of `ATTENTION_STATUSES`.
    unseen: z.boolean().optional(),
    ask: z.string().nullable().optional(),
    // Optional for a hub older than them. Set on a scheduled or triggered run: `title` then says
    // what the run did, `automationName` names its routine and `outcome` how it ended.
    automationName: z.string().nullable().optional(),
    outcome: sessionOutcomeSchema.nullable().optional(),
    // Optional for a hub older than them. `kind` tells the coworker's General from its threads,
    // `createdAt` is where a thread sits in General.
    kind: sessionKindSchema.optional(),
    createdAt: z.string().optional(),
    // Optional for a hub older than it. What a thread opened with, when a person typed it; null
    // for a run the engine started.
    firstMessage: z.string().nullable().optional(),
    // Sent by the overview alone, optional for a hub older than it. The last thing said, as one line;
    // `mine` when the caller wrote it. Null in a conversation older than the hub's record of it.
    lastMessage: z.object({ text: z.string(), mine: z.boolean() }).nullable().optional(),
    // Optional for a hub older than it. When the conversation was archived: the lists the app reads
    // leave archived ones out, so it is null there.
    archivedAt: z.string().nullable().optional(),
    // Optional for a hub older than it. When a run that stopped on a spent plan, with no backup to
    // take over, carries on by itself; null when nothing is paused.
    limitResumesAt: z.string().nullable().optional(),
})
export type Conversation = z.infer<typeof conversationSchema>

// A conversation found by its title, for the search of the web's control center and of the app.
export const conversationHitSchema = z.object({
    id: z.string(),
    agentId: z.string(),
    title: z.string(),
    status: sessionStatusSchema,
    updatedAt: z.string(),
})
export type ConversationHit = z.infer<typeof conversationHitSchema>

// The longest title a person can give a conversation.
export const CONVERSATION_TITLE_MAX = 80

// The name a person gives a conversation. The hub cuts it to CONVERSATION_TITLE_MAX.
export const renameConversationSchema = z.object({ title: z.string().trim().min(1) })

export const adoptConversationSchema = z.object({ engineSessionId: z.string().min(1), title: z.string() })

export const conversationAttachmentSchema = z.object({
    name: z.string(),
    // Workspace path on the agent's Box, the one the agent reads the file from.
    path: z.string(),
    mediaType: z.string(),
})
export type ConversationAttachment = z.infer<typeof conversationAttachmentSchema>

export const conversationMessageMetadataSchema = z.object({
    authorId: z.string().optional(),
    // When the engine stored the message. Optional so an app older than the hub keeps parsing.
    createdAt: z.string().optional(),
    attachments: z.array(conversationAttachmentSchema).optional(),
    // `peaks` is the base36 waveform of the marker (see voice.ts). Optional so an app older than
    // the hub keeps parsing: it falls back to a flat waveform.
    voice: z.object({ transcript: z.string(), src: z.string(), durationMs: z.number(), peaks: z.string().optional() }).optional(),
    // A message no one typed: the routine that fired the run, or the guided install it opens with.
    // The text carries the bare prompt or guide, so an app older than these fields shows a bubble.
    scheduledRun: z.object({ slug: z.string(), name: z.string() }).optional(),
    install: z.object({ agentName: z.string() }).optional(),
    // The Chief of Staff answered in the name of `authorId`. An app older than it shows the author's own bubble.
    relayedBy: z.literal('foreman').optional(),
})
export type ConversationMessageMetadata = z.infer<typeof conversationMessageMetadataSchema>

// Parts are AI SDK UI message parts. Only their `type` is checked here: the client narrows them
// with its own UIMessage generics, and the part union is the AI SDK's to evolve.
export const conversationMessageSchema = z.object({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    parts: z.array(z.looseObject({ type: z.string() })),
    metadata: conversationMessageMetadataSchema.optional(),
})
export type ConversationMessage = z.infer<typeof conversationMessageSchema>

// A conversation read a page at a time. `before`: the turns before that message, the first the app
// holds. `from`: what follows that message, the last of the user the app holds, itself included; empty,
// the last `turns` turns. With neither, the last turns.
export const conversationPageQuerySchema = z.object({ before: z.string().optional(), from: z.string().optional(), turns: z.string().optional() })

// `olderCursor`: the id of the first message while older ones are left to read, null once the page
// reaches the start. `from`: the message a `from` read went on from; null when it was gone (deleted,
// edited) or not asked, and the page then replaces the whole conversation.
export const conversationPageSchema = z.object({ messages: z.array(conversationMessageSchema), olderCursor: z.string().nullable(), from: z.string().nullable() })
export type ConversationPage = z.infer<typeof conversationPageSchema>

// A thread General hangs between its messages, by the time it was opened.
export const generalThreadSchema = z.object({
    id: z.string(),
    title: z.string(),
    status: sessionStatusSchema,
    source: sessionSourceSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
    originAgentId: z.string().nullable(),
    originAgentName: z.string().nullable(),
    automationName: z.string().nullable(),
    outcome: sessionOutcomeSchema.nullable(),
    firstMessage: z.string().nullable(),
})

// What started a thread, as the app's Threads sheet filters them.
export const threadOriginSchema = z.enum(['chat', 'routine', 'webhook', 'coworker'])
export type ThreadOrigin = z.infer<typeof threadOriginSchema>

export function threadOriginOf(source: SessionSource): ThreadOrigin {
    if (source === 'schedule') return 'routine'
    if (source === 'trigger') return 'webhook'
    if (source === 'agent' || source === 'delegate') return 'coworker'
    return 'chat'
}

export const sourcesOfThreadOrigin = (origin: ThreadOrigin): SessionSource[] => sessionSourceSchema.options.filter(source => threadOriginOf(source) === origin)

// A routine as its runs name it: by their routine's name, or by the title of a run that has none.
export const routineRefSchema = z.object({ name: z.string().min(1).max(300), byTitle: z.boolean() })
export type RoutineRef = z.infer<typeof routineRefSchema>

export const routineRefOf = (run: { title: string; automationName?: string | null }): RoutineRef => (run.automationName ? { name: run.automationName, byTitle: false } : { name: run.title, byTitle: true })

export const isRunOf = (thread: { source: SessionSource; title: string; automationName?: string | null }, routine: RoutineRef) => {
    const ref = routineRefOf(thread)
    return (thread.source === 'schedule' || thread.source === 'trigger') && ref.byTitle === routine.byTitle && ref.name === routine.name
}

// How many threads each place of a coworker's list holds. The routines come from their runs, newest
// first, so a routine since deleted keeps its place while it has some.
export const threadRoutineSchema = routineRefSchema.extend({ source: z.enum(['schedule', 'trigger']), runs: z.number().int(), lastFailed: z.boolean() })
export type ThreadRoutine = z.infer<typeof threadRoutineSchema>
export const threadPlacesSchema = z.object({ chats: z.number().int(), fromCoworkers: z.number().int(), routines: z.array(threadRoutineSchema) })
export type ThreadPlaces = z.infer<typeof threadPlacesSchema>

// Every list of threads reads a page of this many at a time, newest first, the way a conversation
// reads its turns: a coworker that a webhook wakes all day opens hundreds of them.
export const THREAD_PAGE_SIZE = 30
// The most a list of conversations reads at once, and all a build before paging ever reads.
export const CONVERSATION_LIST_MAX = 200

// A list of conversations read a page at a time: `limit` of them, those updated at or before `before`
// (the oldest `updatedAt` the app holds, which comes back on both pages). Without `limit`, as many as
// `CONVERSATION_LIST_MAX`, as a build before paging reads them. `with`: the id of the conversation on
// screen, on the page whatever its date, so it is known however far back it sits.
export const conversationListQuerySchema = z.object({ before: z.string().optional(), limit: z.string().optional(), with: z.string().optional() })
export type ConversationListPage = { before?: string; limit?: number; with?: string }

// The query of a page of a list of conversations, as the app sends it.
export function conversationListQueryOf({ before, limit, with: shown }: ConversationListPage): z.infer<typeof conversationListQuerySchema> {
    return { ...(before ? { before } : {}), ...(limit ? { limit: String(limit) } : {}), ...(shown ? { with: shown } : {}) }
}

// The `limit` a list was asked for, when it is a valid one.
export function conversationListLimitOf(limit: string | undefined): number | undefined {
    const asked = Number(limit)
    return limit && Number.isInteger(asked) && asked >= 1 && asked <= CONVERSATION_LIST_MAX ? asked : undefined
}

// `origin` keeps the threads one kind of event started; a hub older than it lists them all.
// `routine` keeps the runs of one routine (`routineByTitle` when it is named by their title); a hub
// older than it ignores it.
export const generalThreadPageQuerySchema = z.object({ before: z.string().optional(), origin: threadOriginSchema.optional(), routine: z.string().max(300).optional(), routineByTitle: z.enum(['true']).optional() })

// The newest threads first. `before` reads the next page, the threads opened at or before it: the one
// on the edge comes back on both. Null once there is nothing older.
export const generalThreadPageSchema = z.object({ threads: z.array(generalThreadSchema), before: z.string().nullable() })
export type GeneralThreadPage = z.infer<typeof generalThreadPageSchema>

// A thread of General as the web app reads it, before the name of the coworker that opened it is added.
export type ThreadRow = Omit<z.infer<typeof generalThreadSchema>, 'originAgentName'>

// `before` reads the next page: the threads opened at or before it, the one on the edge coming back
// on both pages. Null once there is nothing older.
export type ThreadPage = { threads: ThreadRow[]; before: string | null }

// A conversation in the history of a coworker; `id` is null for one that lives on the engine only,
// opened by another coworker and not adopted yet.
export type SessionHistoryEntry = {
    id: string | null
    agentId: string
    engineSessionId: string
    title: string
    status: SessionStatus
    updatedAt: string
    source: SessionSource
    originAgentId: string | null
    originAgentName: string | null
    automationName: string | null
    outcome: SessionOutcome | null
    kind: SessionKind
    createdAt: string
    firstMessage: string | null
    // Absent on an entry drawn before archiving existed, which reads as a thread in use.
    archivedAt?: string | null
    // A conversation started from Slack, which answers there too.
    fromSlack?: boolean
    // When its run, paused on a spent plan, carries on by itself.
    limitResumesAt?: string | null
}

// `before` reads the next page: the threads updated at or before it, the one on the edge coming back
// on both pages. Null once there is nothing older.
export type SessionHistoryPage = { entries: SessionHistoryEntry[]; before: string | null }

// What one row of the Chats screen needs, so the app reads the whole workspace in one request
// instead of one per agent. `latest` is null for an agent nobody has talked to yet.
// `generalSessionId` is the coworker's General, the conversation a tap on its row opens: null before
// its first message, absent from a hub older than it.
export const agentConversationsOverviewSchema = z.array(
    z.object({
        agentId: z.string(),
        latest: conversationSchema.nullable(),
        pending: z.number(),
        generalSessionId: z.string().nullable().optional(),
    }),
)
export type AgentConversationsOverview = z.infer<typeof agentConversationsOverviewSchema>

// One row of the To handle list: a conversation waiting on its human, named by its agent so the
// client has nothing to resolve.
export const toHandleItemSchema = z.object({
    sessionId: z.string(),
    agentId: z.string(),
    agentName: z.string(),
    title: z.string(),
    status: sessionStatusSchema,
    updatedAt: z.string(),
})

// `total` is what the strip header and the tab badge count. `items` is a bounded page of it: a
// workspace can sit on thousands of untouched errors, and the list would otherwise run into
// PostgREST's silent 1000-row cap.
export const toHandleListSchema = z.object({
    items: z.array(toHandleItemSchema),
    total: z.number(),
})
export type ToHandleList = z.infer<typeof toHandleListSchema>

// An answer sent from outside the conversation, a push button above all. `toolCallId` names the card
// it answers, and the hub refuses it once that card is no longer the one waiting: a second tap, or an
// answer given meanwhile in the app. Without it, `reply` is a plain message in the conversation.
export const conversationReplySchema = z.discriminatedUnion('action', [
    z.object({ action: z.enum(['approve', 'deny']), toolCallId: z.string().min(1).max(256) }),
    z.object({ action: z.literal('reply'), toolCallId: z.string().min(1).max(256).optional(), text: z.string().trim().min(1).max(4000) }),
])
export type ConversationReply = z.infer<typeof conversationReplySchema>

export const conversationReplyResultSchema = z.object({ runId: z.string().nullable() })
export type ConversationReplyResult = z.infer<typeof conversationReplyResultSchema>

export const markHandledSchema = z.union([z.object({ sessionIds: z.array(z.string()).min(1) }), z.object({ all: z.literal(true) })])

export const inboxStatusSchema = z.enum(['awaiting_question', 'awaiting_approval', 'awaiting_connector', 'waiting_human', 'awaiting_ack', 'error', 'done'])
export type InboxStatus = z.infer<typeof inboxStatusSchema>

// One row of the web's inbox. A `done` row is one finished conversation, or every unseen run of one
// scheduled task: `sessionId` is the one to open, `sessionIds` every conversation it stands for.
export const inboxItemSchema = z.object({
    id: z.string(),
    sessionId: z.string(),
    sessionIds: z.array(z.string()),
    agentId: z.string(),
    agentName: z.string(),
    status: inboxStatusSchema,
    title: z.string(),
    // The question, approval, heads-up or error the agent left, when one was recorded.
    message: z.string().nullable(),
    updatedAt: z.string(),
    count: z.number(),
})
export type InboxItem = z.infer<typeof inboxItemSchema>

// `running` counts the conversations at work, the line the web shows above the list.
export const inboxSchema = z.object({
    items: z.array(inboxItemSchema),
    running: z.number(),
})
export type Inbox = z.infer<typeof inboxSchema>

// On a conversation's transcript: the time its session last changed when the transcript was read.
// Equal to the `updatedAt` of the conversation in a list read later, the transcript has not moved since.
export const TRANSCRIPT_UPDATED_AT_HEADER = 'x-conversation-updated-at'

export const activeRunSchema =z.object({ runId: z.string().nullable() })
