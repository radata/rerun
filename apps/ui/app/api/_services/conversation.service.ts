import { actorFromContext, assertAgentAccess, assertSessionInWorkspace, keepVisible, visibleSpaceIds, type Actor } from '@/app/api/_auth/access'
import { AuthorizationError, type WorkspaceContext } from '@/app/api/_auth/ownership'
import { createSessionRow, getSessionEngineContext, lastRunError, listSessionRuns, readUsageSeed, resolveAgentTarget, updateSessionStatus } from '@/app/api/_services/chat.service'
import { type HistoryMessage, transformEngineMessages } from '@/lib/chat/engine-history'
import { readTranscriptTail, transcriptPageOf } from '@/lib/chat/transcript-page'
import { EMPTY_SESSION_SNAPSHOT, type SessionSnapshot, type TranscriptPage, type TranscriptTail } from '@/lib/chat/session-snapshot'
import { openSkillProposal, PEEK_STATUSES, pendingRequestPeek, type PendingRequestPeek } from '@/lib/chat/pending-request-peek'
import { recordTranscriptEnd } from '@/app/api/_services/session-preview.service'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { readNotificationPrefs } from '@/app/api/_services/notification-prefs.service'
import { getBrand } from '@/lib/brand/server'
import { recipientLocale } from '@/lib/i18n/recipient-locale'
import { translatorFor } from '@/lib/i18n/server-translator'
import { ATTENTION_NOTIFICATION_COLUMNS, attentionDetailsOf, attentionNotificationsFilter } from '@/lib/notifications/attention-details'
import { inboxShowsFinishedRuns } from '@/lib/notifications/routing'
import { sanitizeIlike } from '@/lib/search/ilike'
import { cancelRun, deleteSession as deleteEngineSession, deleteSessionMessage, EngineRequestError, getSession, getSessionMessagePage, getSessionMessages, listRuns, listSessions, listSkillProposals, setSessionArchived as setEngineSessionArchived, supportsMessageEdit, supportsSessionArchive } from '@/lib/engine/client'
import { ApiError } from '@/lib/api-error'
import { refusal } from '@/lib/i18n/action-error'
import type { EngineConnection, SessionSource } from '@/lib/engine/types'
import { EMPTY_MESSAGE_PAGE, type MessagePageQuery } from '@/lib/engine/message-page'
import { historyEntryById, listAgentSessions, NOT_ARCHIVED } from '@/app/api/_services/session-history.service'
import { ATTENTION_STATUSES, CONVERSATION_TITLE_MAX, FOREMAN_AGENT_ID, engineMessageIdOf, MESSAGE_PAGE_TURNS, needsHuman, type AgentConversationsOverview, type Conversation, type ConversationHit, type ConversationListPage, type SessionStatus, type ToHandleList, reportBestEffortFailure } from '@rerun/contracts'
import type { Database, Json } from '@/app/api/database.types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/supabase/server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { ensureForemanAgentRow } from '@/lib/foreman/agent-row'
import { workspaceHasChiefOfStaff } from '@/lib/foreman/availability.server'
import { copyToShippedForemanRow } from '@/lib/foreman/conversation'

// The app's list of a coworker's conversations: the history, plus what the inbox knows of each one,
// whether a run finished since the caller last opened it, and what a waiting one asks. Under « Only
// when I am needed » a finished run is not news, as on the web's tiles: none reads unseen.
// A page of them with `limit` (`before` the oldest `updatedAt` the app holds), all of them without, as
// the builds before paging read it.
export async function listAgentConversations(ctx: WorkspaceContext, agentId: string, { before, limit, with: shown }: ConversationListPage = {}): Promise<Conversation[]> {
    const page = await listAgentSessions(agentId, actorFromContext(ctx), 'all', before, {}, limit)
    const onScreen = shown && !page.entries.some(entry => entry.id === shown) ? await historyEntryById(agentId, actorFromContext(ctx), shown) : null
    const entries = onScreen ? [...page.entries, onScreen] : page.entries
    const waiting = entries.flatMap(entry => (entry.id && needsHuman(entry.status) ? [{ id: entry.id, agent_id: entry.agentId, engine_session_id: entry.engineSessionId, title: entry.title, updated_at: entry.updatedAt }] : []))
    const filter = attentionNotificationsFilter(waiting)

    // `unseen_runs` answers for `auth.uid()`: it runs as the caller, not through the service role.
    const asCaller = await createClient()
    const [unseen, prefs, notifications, tErrors] = await Promise.all([
        asCaller.rpc('unseen_runs', { p_workspace_id: ctx.workspace.id }),
        readNotificationPrefs(ctx.userId, ctx.workspace.id).catch(() => null),
        filter ? selectMany(ctx.supabase, 'notifications', ATTENTION_NOTIFICATION_COLUMNS, filter, { column: 'created_at', ascending: false }) : { data: [], error: null },
        Promise.all([recipientLocale(ctx.supabase, ctx.userId, ctx.workspace.id), getBrand()]).then(([locale, brand]) => translatorFor(locale, 'chatErrors', brand.name)),
    ])
    const counted = prefs && inboxShowsFinishedRuns(prefs, agentId) ? (unseen.data ?? []) : []
    const unseenIds = unseen.error || !prefs ? null : new Set(counted.filter(run => run.agent_id === agentId).map(run => run.session_id))
    const details = notifications.error ? {} : attentionDetailsOf(waiting, notifications.data ?? [], ctx.userId, tErrors)

    return entries.map(entry => ({
        ...entry,
        ...(unseenIds && { unseen: !!entry.id && unseenIds.has(entry.id) }),
        ask: entry.id ? (details[entry.id]?.message ?? null) : null,
    }))
}

// The workspace's coworkers whose Box the caller reaches: every list of conversations stops there.
function reachableAgents(ctx: WorkspaceContext): Promise<{ id: string; name: string }[]> {
    return agentsReachedBy(actorFromContext(ctx), ctx.supabase)
}

async function agentsReachedBy(actor: Actor, supabase: SupabaseClient<Database>): Promise<{ id: string; name: string }[]> {
    const [{ data, error }, spaces] = await Promise.all([selectMany(supabase, 'agents', ['id', 'name', 'space_id'] as const, { workspace_id: actor.workspaceId, kind: 'coworker' }), visibleSpaceIds(actor)])
    if (error) throw error
    return keepVisible(data ?? [], spaces, agent => agent.space_id)
}

const OVERVIEW_COLUMNS = ['id', 'engine_session_id', 'source'] as const

// What the app badges on an agent row: a conversation it cannot move forward without a human. An
// errored one is not counted, the row says "Error" on its own.
const PENDING_STATUSES = ['awaiting_question', 'awaiting_approval', 'awaiting_connector', 'awaiting_ack'] as const

type CoworkerPreviewRow = Database['public']['Functions']['coworker_previews']['Returns'][number]

function lastMessageOf(row: CoworkerPreviewRow, userId: string): Conversation['lastMessage'] {
    if (!row.last_message || (row.last_message_from !== 'user' && row.last_message_from !== 'agent')) return null
    return { text: row.last_message, mine: row.last_message_from === 'user' && row.last_message_author_id === userId }
}

// The whole Chats screen in one request, bounded by the coworkers rather than their conversations:
// `coworker_previews` reads each coworker's latest conversation in one probe of an index, with the
// last thing said in it, as the web's list does. Engine-only conversations (opened on this agent by
// another one, not adopted yet) are left out on purpose: they are always idle, so they change
// neither the count nor the latest row, and skipping them is what keeps this off the Boxes.
export async function listWorkspaceConversationOverview(ctx: WorkspaceContext): Promise<AgentConversationsOverview> {
    const agentIds = (await reachableAgents(ctx)).map(a => a.id)
    if (agentIds.length === 0) return []

    // As the caller, like the web's list: the function is theirs to run, and its policies stop at the Boxes they reach.
    const asCaller = await createClient()
    // A coworker has one General at most: that read is bounded by the coworkers too.
    const [previews, { data: pendingRows, error: pendingError }, { data: generalRows, error: generalError }] = await Promise.all([
        asCaller.rpc('coworker_previews', { p_workspace_id: ctx.workspace.id }),
        selectMany(ctx.supabase, 'sessions', ['agent_id'] as const, { agent_id: agentIds, status: [...PENDING_STATUSES], ...NOT_ARCHIVED }),
        selectMany(ctx.supabase, 'sessions', ['id', 'agent_id'] as const, { agent_id: agentIds, kind: 'general' }),
    ])
    if (previews.error) throw previews.error
    if (pendingError) throw pendingError
    if (generalError) throw generalError

    const reachable = new Set(agentIds)
    const latestRows = (previews.data ?? []).filter((row): row is CoworkerPreviewRow & { session_id: string; title: string; status: SessionStatus; updated_at: string } => reachable.has(row.agent_id) && !!row.session_id && row.title !== null && !!row.status && !!row.updated_at)
    const { data: details, error: detailsError } = latestRows.length > 0 ? await selectMany(ctx.supabase, 'sessions', OVERVIEW_COLUMNS, { id: latestRows.map(row => row.session_id) }) : { data: [], error: null }
    if (detailsError) throw detailsError
    const detailsById = new Map((details ?? []).map(row => [row.id, row]))

    const latestByAgent = new Map<string, Conversation>()
    for (const row of latestRows) {
        const detail = detailsById.get(row.session_id)
        if (!detail) continue
        latestByAgent.set(row.agent_id, {
            id: row.session_id,
            agentId: row.agent_id,
            engineSessionId: detail.engine_session_id,
            title: row.title,
            status: row.status,
            source: (detail.source ?? 'dashboard') as SessionSource,
            updatedAt: row.updated_at,
            // Resolving the origin agent would cost a second lookup for a label the row never
            // shows: the Chats screen prints the status, the agent's own history prints the name.
            originAgentName: null,
            lastMessage: lastMessageOf(row, ctx.userId),
        })
    }

    const pendingByAgent = new Map<string, number>()
    for (const row of pendingRows ?? []) pendingByAgent.set(row.agent_id, (pendingByAgent.get(row.agent_id) ?? 0) + 1)
    const generalByAgent = new Map((generalRows ?? []).map(row => [row.agent_id, row.id]))

    return agentIds.map(agentId => ({ agentId, latest: latestByAgent.get(agentId) ?? null, pending: pendingByAgent.get(agentId) ?? 0, generalSessionId: generalByAgent.get(agentId) ?? null }))
}

const SEARCH_COLUMNS = ['id', 'agent_id', 'title', 'status', 'updated_at'] as const

const SEARCH_LIMIT = 20
const AGENT_RECENT_LIMIT = 8

export type { ConversationHit } from '@rerun/contracts'

// Conversations found by their title, newest first, for the control center. Scoped through the
// coworkers the caller reaches, which is also what proves a given `agentId` is the caller's to read. With
// an agent and no text it lists that agent's latest ones. Engine-only conversations have no row to
// match and are left out, as in the overview above.
export async function searchWorkspaceConversations(ctx: WorkspaceContext, query: string, agentId?: string): Promise<ConversationHit[]> {
    return searchConversationsAs(actorFromContext(ctx), query, agentId)
}

// The same search for a caller with no browser session (an API key). A caller who is no member has
// no conversation of the Chief of Staff to find.
export async function searchConversationsAs(actor: Actor, query: string, agentId?: string): Promise<ConversationHit[]> {
    const text = sanitizeIlike(query)
    if (!text && !agentId) return []

    const supabase = createServiceRoleClient()
    // The Chief of Staff's conversations are the caller's own, under the name the apps call it by; a white label workspace has none.
    const ownerId = actor.kind === 'user' && (await workspaceHasChiefOfStaff(actor.workspaceId)) ? actor.userId : null
    const foremanId = ownerId && (!agentId || agentId === FOREMAN_AGENT_ID) ? await ensureForemanAgentRow(supabase, actor.workspaceId) : null
    const workspaceAgentIds = agentId === FOREMAN_AGENT_ID ? [] : (await agentsReachedBy(actor, supabase)).map(a => a.id)
    const agentIds = agentId && agentId !== FOREMAN_AGENT_ID ? workspaceAgentIds.filter(id => id === agentId) : workspaceAgentIds
    if (agentIds.length === 0 && !foremanId) return []

    const titled = text ? { title: { ilike: `%${text}%` } } : {}
    const limit = text ? SEARCH_LIMIT : AGENT_RECENT_LIMIT
    const [coworkers, foreman] = await Promise.all([
        agentIds.length ? selectMany(supabase, 'sessions', SEARCH_COLUMNS, { agent_id: agentIds, ...NOT_ARCHIVED, ...titled }, { column: 'updated_at', ascending: false }, limit) : Promise.resolve({ data: [], error: null }),
        foremanId && ownerId ? selectMany(supabase, 'sessions', SEARCH_COLUMNS, { agent_id: foremanId, owner_user_id: ownerId, ...NOT_ARCHIVED, ...titled }, { column: 'updated_at', ascending: false }, limit) : Promise.resolve({ data: [], error: null }),
    ])
    if (coworkers.error) throw coworkers.error
    if (foreman.error) throw foreman.error

    const hits = [...(coworkers.data ?? []), ...(foreman.data ?? [])].map(row => ({ id: row.id, agentId: row.agent_id === foremanId ? FOREMAN_AGENT_ID : row.agent_id, title: row.title, status: row.status, updatedAt: row.updated_at }))
    return hits.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit)
}

const TO_HANDLE_COLUMNS = ['id', 'agent_id', 'title', 'status', 'updated_at'] as const

// The three requests an agent is blocked on, and the three states it merely leaves behind. They are
// read separately so the blocking ones are never pushed out of the page by a pile of old errors,
// which is exactly what a busy workspace accumulates.
const BLOCKING_STATUSES = ['awaiting_question', 'awaiting_approval', 'awaiting_connector'] as const
const TRAILING_STATUSES = ATTENTION_STATUSES.filter(status => !BLOCKING_STATUSES.includes(status as (typeof BLOCKING_STATUSES)[number]))

// How many rows each half of the page brings back. The count beside them stays exact.
const TO_HANDLE_PAGE = 50

// Everything in the workspace waiting on its human, the list the web's To handle tab shows for one
// agent at a time, bounded and with the blocking requests first.
export async function listWorkspaceToHandle(ctx: WorkspaceContext): Promise<ToHandleList> {
    const namesById = new Map((await reachableAgents(ctx)).map(a => [a.id, a.name]))
    if (namesById.size === 0) return { items: [], total: 0 }

    const agentIds = [...namesById.keys()]
    const newestFirst = { column: 'updated_at', ascending: false } as const

    const [blocking, trailing, counted] = await Promise.all([
        selectMany(ctx.supabase, 'sessions', TO_HANDLE_COLUMNS, { agent_id: agentIds, status: [...BLOCKING_STATUSES], ...NOT_ARCHIVED }, newestFirst, TO_HANDLE_PAGE),
        selectMany(ctx.supabase, 'sessions', TO_HANDLE_COLUMNS, { agent_id: agentIds, status: [...TRAILING_STATUSES], ...NOT_ARCHIVED }, newestFirst, TO_HANDLE_PAGE),
        selectCount(ctx.supabase, 'sessions', { agent_id: agentIds, status: [...ATTENTION_STATUSES], ...NOT_ARCHIVED }),
    ])
    if (blocking.error) throw blocking.error
    if (trailing.error) throw trailing.error
    if (counted.error) throw counted.error

    const items = [...(blocking.data ?? []), ...(trailing.data ?? [])].map(row => ({
        sessionId: row.id,
        agentId: row.agent_id,
        agentName: namesById.get(row.agent_id) ?? 'Coworker',
        title: row.title,
        status: row.status,
        updatedAt: row.updated_at,
    }))

    return { items, total: counted.data ?? items.length }
}

export type PendingCard = { sessionId: string; agentId: string; agentName: string; title: string; status: string; updatedAt: string; peek: PendingRequestPeek }

const PENDING_CARDS_PAGE = 20

// The cards the caller's coworkers stopped on, each with what it asks, for the Chief of Staff to
// answer in their name. Only the requests that block a run: a heads-up or an error asks for nothing.
// The Chief of Staff's own threads have no agent row, so they never show here.
export async function listPendingCards(actor: Actor): Promise<PendingCard[]> {
    const supabase = createServiceRoleClient()
    const namesById = new Map((await agentsReachedBy(actor, supabase)).map(agent => [agent.id, agent.name]))
    if (namesById.size === 0) return []

    const { data, error } = await selectMany(supabase, 'sessions', TO_HANDLE_COLUMNS, { agent_id: [...namesById.keys()], status: [...BLOCKING_STATUSES], ...NOT_ARCHIVED }, { column: 'updated_at', ascending: false }, PENDING_CARDS_PAGE)
    if (error) throw error

    const cards = await Promise.all(
        (data ?? []).map(async (row): Promise<PendingCard | null> => {
            const peek = await readPendingRequest(row.id, actor).catch(() => null)
            if (!peek) return null
            return { sessionId: row.id, agentId: row.agent_id, agentName: namesById.get(row.agent_id) ?? 'Coworker', title: row.title, status: row.status, updatedAt: row.updated_at, peek }
        })
    )
    return cards.filter(card => card !== null)
}

// Acknowledging without answering, the same write the board store makes behind « Mark as read ».
// `'all'` empties what the caller reaches, which is what the button of that name promises even when
// the list it sits above only showed a page. The agent filter is what scopes the write; the
// status filter is the race guard: a conversation back in `working` between the render and the tap
// belongs to its run.
export async function markSessionsHandled(ctx: WorkspaceContext, sessionIds: string[] | 'all'): Promise<void> {
    const supabase = createServiceRoleClient()
    const [agentIds, chief] = await Promise.all([reachableAgents(ctx).then(agents => agents.map(a => a.id)), selectMaybeSingle(supabase, 'agents', ['id'] as const, { workspace_id: ctx.workspace.id, kind: 'foreman' })])
    const handled = (agentId: string[] | string, owner?: string) => {
        let update = supabase
            .from('sessions')
            .update<Database['public']['Tables']['sessions']['Update']>({ status: 'idle' })
            .in('agent_id', Array.isArray(agentId) ? agentId : [agentId])
            .in('status', [...ATTENTION_STATUSES])
        if (owner) update = update.eq('owner_user_id', owner)
        if (sessionIds !== 'all') update = update.in('id', sessionIds)
        return update.select('id')
    }
    if (agentIds.length) await handled(agentIds)
    // The Chief of Staff's conversations with the caller, theirs alone to set aside.
    if (chief.data) for (const row of (await handled(chief.data.id, ctx.userId)).data ?? []) await copyToShippedForemanRow(row.id)
}

// The name a person gives a conversation, shared by everyone who reaches it. General keeps its
// fixed name: the `kind` filter leaves its row untouched, and no row written means nothing renamed.
export async function renameSession(sessionId: string, title: string): Promise<boolean> {
    const name = title.trim().slice(0, CONVERSATION_TITLE_MAX)
    if (!name) return false
    const session = await assertSessionInWorkspace(sessionId)
    const { data, error } = await createServiceRoleClient().from('sessions').update<Database['public']['Tables']['sessions']['Update']>({ title: name }).eq('id', session.id).eq('kind', 'thread').select('id')
    // Thrown, so a failed write is not answered as General refusing a new name.
    if (error) throw new Error(`Failed to rename session ${session.id}: ${error.message}`)
    if (data?.length) await copyToShippedForemanRow(session.id)
    return !!data?.length
}

type SessionUpdate = Database['public']['Tables']['sessions']['Update']

// Set aside: out of every list, its run stopped, and refused any new turn until it is restored. The
// hub's column is what refuses it; the machine refuses it as well once it knows how, which also
// covers what reaches it without the hub (a job ending on a linked computer). General never goes.
export async function archiveConversation(sessionId: string, actor?: Actor): Promise<boolean> {
    const session = await assertSessionInWorkspace(sessionId, actor)
    const supabase = createServiceRoleClient()
    const { data, error } = await supabase.from('sessions').update<SessionUpdate>({ archived_at: new Date().toISOString(), status: 'idle' }).eq('id', session.id).eq('kind', 'thread').select('id')
    if (error) throw new Error(`Failed to archive session ${session.id}: ${error.message}`)
    if (!data?.length) return false
    await archiveOnEngine(session.id, true, actor).catch(err => console.error('[conversation] the machine did not archive the conversation', err))
    // Its tab closes on every device of every member at their next look; the copy the shipped builds
    // of the app list the Chief of Staff's conversations from goes with it.
    await Promise.all([supabase.from('open_chats').delete().eq('session_id', session.id), supabase.from('foreman_conversations').delete().eq('id', session.id), markSeenByRecipients(session)])
    return true
}

type SessionReadInsert = Database['public']['Tables']['session_reads']['Insert']

// `recipients` is keyed by user id (`{ "<user id>": "mine" }`), as `unseen_runs` reads it with `?`.
function recipientIdsOf(recipients: Json | null): string[] {
    if (Array.isArray(recipients)) return recipients.filter((id): id is string => typeof id === 'string')
    return recipients && typeof recipients === 'object' ? Object.keys(recipients) : []
}

// An archived thread runs no more, so what it finished is read for everyone it was told to: wherever it
// was archived from (the app, a key, the coworker itself), it leaves every inbox.
async function markSeenByRecipients(session: { id: string; agent_id: string; engine_session_id: string | null }): Promise<void> {
    if (!session.engine_session_id) return
    const supabase = createServiceRoleClient()
    const { data, error } = await selectMany(supabase, 'notifications', ['recipients'] as const, { agent_id: session.agent_id, engine_session_id: session.engine_session_id, kind: 'done' })
    if (error) return console.error('[conversation] could not read who was told about the archived conversation', error)
    const userIds = new Set((data ?? []).flatMap(row => recipientIdsOf(row.recipients)))
    if (userIds.size === 0) return
    const seenAt = new Date().toISOString()
    const rows = [...userIds].map((userId): SessionReadInsert => ({ session_id: session.id, user_id: userId, seen_at: seenAt }))
    const { error: readError } = await supabase.from('session_reads').upsert<SessionReadInsert>(rows, { onConflict: 'session_id,user_id' })
    if (readError) console.error('[conversation] could not mark the archived conversation read', readError)
}

// The machine first: should it fail, the thread stays archived on both sides rather than live on the
// hub and still refused by the machine.
export async function restoreConversation(sessionId: string, actor?: Actor): Promise<boolean> {
    const session = await assertSessionInWorkspace(sessionId, actor)
    const supabase = createServiceRoleClient()
    const { data: row } = await selectMaybeSingle(supabase, 'sessions', ['kind'] as const, { id: session.id })
    if (row?.kind !== 'thread') return false
    try {
        await archiveOnEngine(session.id, false, actor)
    } catch (err) {
        if (!(err instanceof EngineRequestError && err.status === 404)) throw err
    }
    const { error } = await supabase.from('sessions').update<SessionUpdate>({ archived_at: null }).eq('id', session.id)
    if (error) throw new Error(`Failed to restore session ${session.id}: ${error.message}`)
    await copyToShippedForemanRow(session.id)
    return true
}

// For good: the machine deletes what was said, then the row goes, and its open tabs with it. A machine
// that predates it keeps the row: deleted on the hub alone, the thread would come back as one the
// machine holds and the hub does not.
export async function deleteConversation(sessionId: string, actor?: Actor): Promise<boolean> {
    const session = await assertSessionInWorkspace(sessionId, actor)
    const { data: row } = await selectMaybeSingle(createServiceRoleClient(), 'sessions', ['kind'] as const, { id: session.id })
    if (row?.kind !== 'thread') return false
    await removeConversation(session.id, actor)
    return true
}

// A General held by one member, emptied for good on their word: the machine deletes what was said and
// the row goes, so the next message opens a new General. One every member shares is never emptied
// for all of them. Its threads stay.
export async function clearGeneralConversation(sessionId: string, actor?: Actor): Promise<boolean> {
    const session = await assertSessionInWorkspace(sessionId, actor)
    const { data: row } = await selectMaybeSingle(createServiceRoleClient(), 'sessions', ['kind'] as const, { id: session.id })
    if (row?.kind !== 'general' || !session.owner_user_id) return false
    await removeConversation(session.id, actor)
    return true
}

async function removeConversation(sessionId: string, actor?: Actor): Promise<void> {
    const ctx = await getSessionEngineContext(sessionId, actor)
    if (ctx?.engineSessionId) {
        if (!(await supportsSessionArchive(ctx.conn))) throw new ApiError(409, refusal('conversationDeleteEngineOutdated'))
        try {
            await deleteEngineSession(ctx.conn, ctx.engineAgentId, ctx.engineSessionId)
        } catch (err) {
            if (!(err instanceof EngineRequestError && err.status === 404)) throw err
        }
    }
    const supabase = createServiceRoleClient()
    const { error } = await supabase.from('sessions').delete().eq('id', sessionId)
    if (error) throw new Error(`Failed to delete session ${sessionId}: ${error.message}`)
    await supabase.from('foreman_conversations').delete().eq('id', sessionId)
}

// False only when the machine of the workspace answers that it predates deleting a conversation: the
// list then shows Delete disabled, with why. No machine yet, or one that does not answer, keeps it on.
export async function conversationsDeletable(workspaceId: number): Promise<boolean> {
    const engine = await findWorkspaceEngine(workspaceId).catch(() => null)
    if (!engine) return true
    return supportsSessionArchive(engine.conn).catch(() => true)
}

async function archiveOnEngine(sessionId: string, archived: boolean, actor?: Actor): Promise<void> {
    const ctx = await getSessionEngineContext(sessionId, actor)
    if (!ctx?.engineSessionId) return
    if (await supportsSessionArchive(ctx.conn)) return setEngineSessionArchived(ctx.conn, ctx.engineAgentId, ctx.engineSessionId, archived)
    if (archived) await cancelSessionRuns(sessionId, actor)
}

// Creates the Supabase mirror row for an engine-only session so it can be
// opened and continued like a regular session. Idempotent per engine session.
export async function adoptEngineSession(agentId: string, engineSessionId: string, title: string, actor?: Actor): Promise<string> {
    const { actor: caller, agent } = await assertAgentAccess(agentId, 'use', actor)
    const workspaceId = agent.workspace_id
    const supabase = createServiceRoleClient()

    const { data: existing } = await selectMaybeSingle(supabase, 'sessions', ['id'] as const, { agent_id: agentId, engine_session_id: engineSessionId })
    if (existing) return existing.id

    const target = await resolveAgentTarget(agentId, 'use', caller)
    const session = (await getSession(target.conn, target.engineAgentId, engineSessionId)) ?? (await listSessions(target.conn, target.engineAgentId)).find(s => s.id === engineSessionId)
    // A row is only ever a mirror of a session this agent holds: the column is unique across
    // workspaces, so a made-up id would otherwise squat another workspace's session.
    if (!session) throw new AuthorizationError('conversationNotFound')

    let originAgentId: string | null = null
    if (session?.originAgentId) {
        const { data: origin } = await selectMaybeSingle(supabase, 'agents', ['id'] as const, { engine_agent_id: session.originAgentId, workspace_id: workspaceId })
        originAgentId = origin?.id ?? null
    }

    return createSessionRow(agentId, engineSessionId, title, originAgentId, session?.source)
}

export async function readSessionMessages(sessionId: string): Promise<HistoryMessage[]> {
    return (await readSessionTranscript(sessionId)).messages
}

// The transcript with the time the session row last changed, read before the messages: a change
// landing between the two leaves the time older than the messages, never newer.
export async function readSessionTranscript(sessionId: string, actor?: Actor): Promise<{ messages: HistoryMessage[]; updatedAt: string | null }> {
    const ctx = await getSessionEngineContext(sessionId, actor)
    if (!ctx || !ctx.engineSessionId) return { messages: [], updatedAt: ctx?.updatedAt ?? null }

    const messages = await getSessionMessages(ctx.conn, ctx.engineAgentId, ctx.engineSessionId)
    return { messages: transformEngineMessages(messages), updatedAt: ctx.updatedAt ?? null }
}

// The turns before `before`, a message the chat holds. Null when that message is gone.
export async function readSessionPage(sessionId: string, before: string): Promise<TranscriptPage | null> {
    const ctx = await getSessionEngineContext(sessionId)
    const engineBefore = engineMessageIdOf(before)
    if (!ctx || !ctx.engineSessionId || !engineBefore) return null
    const page = await getSessionMessagePage(ctx.conn, ctx.engineAgentId, ctx.engineSessionId, { turns: MESSAGE_PAGE_TURNS, before: engineBefore })
    return page && transcriptPageOf(page)
}

// What a conversation on screen reads once a run moved it: from its last message of the user on. When
// that message went (deleted, edited), the last `turns` turns, for the chat to start over from.
export async function readSessionTail(sessionId: string, from: string | null, turns = MESSAGE_PAGE_TURNS): Promise<TranscriptTail> {
    const ctx = await getSessionEngineContext(sessionId)
    if (!ctx || !ctx.engineSessionId) return { messages: [], olderCursor: null, from: null }
    const { conn, engineAgentId, engineSessionId } = ctx
    return readTranscriptTail(query => getSessionMessagePage(conn, engineAgentId, engineSessionId, query), from, turns)
}

// What the app reads of a conversation a page at a time: the turns before `before`, or what follows
// `from` (its last `turns` turns when `from` is empty or gone), with the version of the conversation it
// was read at. Null when the message `before` names is gone.
export async function readConversationPage(sessionId: string, query: { before?: string; from?: string; turns: number }): Promise<{ page: TranscriptTail; updatedAt: string | null } | null> {
    const ctx = await getSessionEngineContext(sessionId)
    if (!ctx || !ctx.engineSessionId) return { page: { messages: [], olderCursor: null, from: null }, updatedAt: ctx?.updatedAt ?? null }
    const { conn, engineAgentId, engineSessionId, updatedAt } = ctx
    const readPage = (page: MessagePageQuery) => getSessionMessagePage(conn, engineAgentId, engineSessionId, page)
    if (query.before) {
        const engineBefore = engineMessageIdOf(query.before)
        const page = engineBefore ? await readPage({ turns: query.turns, before: engineBefore }) : null
        return page && { page: { ...transcriptPageOf(page), from: null }, updatedAt: updatedAt ?? null }
    }
    return { page: await readTranscriptTail(readPage, query.from || null, query.turns), updatedAt: updatedAt ?? null }
}

// What the conversation waits on, read the way the chat would read it when opened: its last turn is
// enough. Without its proposals, the request is still worth showing.
export async function readPendingRequest(sessionId: string, actor?: Actor): Promise<PendingRequestPeek> {
    const ctx = await getSessionEngineContext(sessionId, actor)
    if (!ctx || !ctx.engineSessionId) return pendingRequestPeek([])
    const { conn, engineAgentId, engineSessionId } = ctx
    const [lastTurn, proposals] = await Promise.all([getSessionMessagePage(conn, engineAgentId, engineSessionId, { turns: 1 }),listSkillProposals(conn, engineAgentId, engineSessionId).catch(() => [])])
    return pendingRequestPeek(transformEngineMessages(lastTurn?.messages ?? []), openSkillProposal(proposals))
}

// Everything a reopened conversation shows, from one resolution of the session and one read of its
// runs: its last turns, the older ones read as the person scrolls up. Each part fails on its own: a
// transcript with no usage gauge beats no transcript at all.
export async function readSessionSnapshot(sessionId: string): Promise<SessionSnapshot> {
    const ctx = await getSessionEngineContext(sessionId)
    if (!ctx || !ctx.engineSessionId) return EMPTY_SESSION_SNAPSHOT
    const { conn, engineAgentId, engineSessionId } = ctx

    const [page, runs, proposals] = await Promise.all([
        getSessionMessagePage(conn, engineAgentId, engineSessionId, { turns: MESSAGE_PAGE_TURNS })
            .then(last => transcriptPageOf(last ?? EMPTY_MESSAGE_PAGE))
            .catch(() => transcriptPageOf(EMPTY_MESSAGE_PAGE)),
        listSessionRuns(conn, engineAgentId, engineSessionId).catch(() => null),
        listSkillProposals(conn, engineAgentId, engineSessionId).catch(() => []),
    ])
    const usage = runs?.lastDone ? await readUsageSeed(conn, engineAgentId, runs.lastDone).catch(() => null) : null

    return { ...page, usage, lastError: lastRunError(runs?.latest), activeRunId: runs?.running?.id ?? null, proposals }
}

// Whether the machine running the conversation can edit and delete its messages: a box that has
// not updated yet would only append.
export async function conversationTakesMessageEdits(sessionId: string): Promise<boolean> {
    const ctx = await getSessionEngineContext(sessionId)
    return !!ctx?.engineSessionId && (await supportsMessageEdit(ctx.conn))
}

// One message taken out of a conversation, by its id as the chat holds it (`engine-<row id>`). A
// reply goes whole, its tool calls with it. Answers the engine ids that went.
export async function deleteConversationMessage(sessionId: string, messageId: string, actor?: Actor): Promise<string[]> {
    const engineMessageId = engineMessageIdOf(messageId)
    const ctx = await getSessionEngineContext(sessionId, actor)
    if (!engineMessageId || !ctx || !ctx.engineSessionId) throw new ApiError(404, refusal('messageNotFound'))
    if (!(await supportsMessageEdit(ctx.conn))) throw new ApiError(409, refusal('messageEditEngineOutdated'))
    let deletedIds: string[]
    try {
        deletedIds = await deleteSessionMessage(ctx.conn, ctx.engineAgentId, ctx.engineSessionId, engineMessageId)
    } catch (err) {
        if (err instanceof EngineRequestError && err.status === 404) throw new ApiError(404, refusal('messageNotFound'))
        if (err instanceof EngineRequestError && err.status === 409) throw new ApiError(409, refusal('messageEditRunInFlight'))
        throw err
    }
    await settleAfterDelete(sessionId, ctx.conn, ctx.engineAgentId, ctx.engineSessionId).catch(err => console.error('[conversation] could not settle the row after a deleted message', err))
    await copyToShippedForemanRow(sessionId)
    return deletedIds
}

// The row of the conversation follows what is left of it: the line under the coworker, and a wait on
// a card that went with the deleted reply.
async function settleAfterDelete(sessionId: string, conn: EngineConnection, engineAgentId: string, engineSessionId: string): Promise<void> {
    const messages = transformEngineMessages(await getSessionMessages(conn, engineAgentId, engineSessionId))
    await recordTranscriptEnd(sessionId, messages)
    const supabase = createServiceRoleClient()
    const { data: row } = await selectMaybeSingle(supabase, 'sessions', ['status'] as const, { id: sessionId })
    if (!row || !PEEK_STATUSES.has(row.status)) return
    const proposal = row.status === 'awaiting_approval' ? openSkillProposal(await listSkillProposals(conn, engineAgentId, engineSessionId)) : null
    if (pendingRequestPeek(messages).pending || proposal) return
    // Only the wait read above: a run started meanwhile owns the status now.
    await supabase.from('sessions').update<Database['public']['Tables']['sessions']['Update']>({ status: 'idle' }).eq('id', sessionId).eq('status', row.status)
}

// Stop covers the whole conversation, not just the run this client happens to be streaming. A run
// nobody holds the id of anymore — a tab closed mid-stream, a duplicate send that raced — would
// otherwise keep going and write its answer minutes later, on top of what the agent already said.
export async function cancelSessionRuns(sessionId: string, actor?: Actor): Promise<void> {
    const ctx = await getSessionEngineContext(sessionId, actor)
    if (!ctx || !ctx.engineSessionId) return
    const runs = await listRuns(ctx.conn, ctx.engineAgentId, { sessionId: ctx.engineSessionId, status: 'running', limit: 200 })
    const running = runs.filter(r => r.sessionId === ctx.engineSessionId && r.status === 'running')
    await Promise.all(running.map(r => cancelRun(ctx.conn, ctx.engineAgentId, r.id).catch(err => reportBestEffortFailure(err, 'run not cancelled', { run: r.id }))))
}

// `onlyWhileWorking` is the reconnection's safety net: the engine's notification already settles a run's
// end (`done` to idle, a card to `awaiting_*`), so that write may only catch a session left `working`
// and never move one that waits on an answer. A stop or a closed card passes no option.
export async function finalizeSession(sessionId: string, status: 'idle' | 'error', options?: { onlyWhileWorking?: boolean }): Promise<void> {
    await assertSessionInWorkspace(sessionId)
    if (!options?.onlyWhileWorking) return updateSessionStatus(sessionId, status)
    await createServiceRoleClient().from('sessions').update<Database['public']['Tables']['sessions']['Update']>({ status }).eq('id', sessionId).eq('status', 'working')
}
