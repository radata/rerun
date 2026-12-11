import { after } from 'next/server'
import { agentAddress, agentKindOfEngineId, agentKindPolicy, FOREMAN_AGENT_ID, ORGANIZATION_AUTHOR_ID, parseCoworkerLook, RERUN_BUDGET_ERROR_CODE, RERUN_CONNECTION_ID, RUN_ERROR_CODES, type AgentKind, type Brand, type CoworkerLook } from '@rerun/contracts'

import { memberActor } from '@/app/api/_auth/access'
import { membersReachingBox } from '@/app/api/_auth/box-reach'
import { selectWorkspaceMembers } from '@/app/api/_auth/workspace-members'
import type { Database } from '@/app/api/database.types'
import { relayToSlack } from '@/app/api/_services/slack-outbound.service'
import { BANNER_WARM_INLINE_MS, alertBanner, buildUnsubscribeUrl, emailPortrait, pushNotification, sendNotificationEmail } from '@rerun/cloud/email'
import { brandAppUrl, brandNotificationUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { seedSessionTitle } from '@/lib/chat/session-title'
import type { NotificationPayload } from '@/lib/engine/types'
import { suppressesErrorEmail } from '@/lib/notifications/budget-notice'
import { recipientLocale } from '@/lib/i18n/recipient-locale'
import { ALERT_STATE_OF_KIND, awaitedApp, holdsARun, incidentMessage, opensConversation } from '@/lib/notifications/incident-email'
import { incidentKeyFor, resolvedIncidentKeysFor } from '@/lib/notifications/incidents'
import { agentReplyOf, automatedRunOutcome, automatedRunReport, completionStatus, endsWell, isCancelled, isQuietCompletion, isRunCompletion, isSilentRoutineEnd, limitResumesAt, storedKind, type StoredNotification } from '@/lib/notifications/inbound'
import { coworkerRuleOf, normalizeNotificationPrefs } from '@/lib/notifications/prefs'
import { isPresent } from '@/lib/notifications/presence'
import { emailReasonSentence } from '@/lib/notifications/reason-copy'
import { computeRecipients, isUrgentKind, needsOwnerFollow, wantsIncidentEmail, type IncidentKind, type NotificationReason, type NotificationRecipients, type RoutedEvent, type RoutedMember } from '@/lib/notifications/routing'
import { loadEmailRecipient } from '@/lib/email/recipient'
import { translatorFor } from '@/lib/i18n/server-translator'
import { coworkerAlertBoard } from '@/lib/og/alert-crew'
import { loadServiceCatalog } from '@/lib/templates/catalog'
import { copyToShippedForemanRow, openForemanRoutineThread } from '@/lib/foreman/conversation'
import { isCheckinAnnouncement, openCheckinThread } from '@/lib/foreman/checkin-thread'
import { generateRunTitle } from '@/lib/ai/generate-run-title'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { toJson } from '@rerun/db/json'
import { alertSignedOutAccounts, closeReconnectedAccounts } from './ai-account-alert.service'
import { ensureSessionRow } from './chat.service'
import { attempted, sendWithinCap } from './email-cap.service'
import { recordAgentReply } from './session-preview.service'
import { alertOnRunEnd } from './run-alert.service'
import { participantIdOf, recordSessionParticipant } from './notification-audience.service'
import { readMembersNotificationPrefs, writeNotificationPrefs } from './notification-prefs.service'
import { loadPresence } from './presence.service'
import { authenticateEngineToken } from './workspace-engine.service'
import { workspaceHasChiefOfStaff } from '@/lib/foreman/availability.server'
import { ensureForemanAgentRow } from '@/lib/foreman/agent-row'
import { resolveWorkspaceMemberEmail, resolveWorkspaceOwner } from './workspace-owner.service'
import { emitWebhookEvent, workspaceHasWebhooks } from '@/lib/webhooks/emit'
import { webhookEventsOfNotification } from '@/lib/webhooks/engine-events'
import { webhookOrigin } from '@/lib/webhooks/payload'
import { captureServer, deterministicUuid } from '@rerun/analytics/server'
import { emailTranslator } from '@rerun/emails/i18n'

type NotificationInsert = Database['public']['Tables']['notifications']['Insert']
type SessionUpdate = Database['public']['Tables']['sessions']['Update']
type SessionSource = Database['public']['Enums']['session_source']
type ServiceRoleClient = ReturnType<typeof createServiceRoleClient>

export type RecordNotificationResult = { ok: true } | { ok: false; status: number; error: string }

// `token` is the engine's RERUN_API_KEY, which names one workspace: the same identity the engine
// uses for /api/embed and for the Hub. `notifications.space_id` records which Box the agent was
// sitting in when it spoke, and nothing reads it back — the inbox filters on the workspace.
export async function recordNotification(token: string, payload: NotificationPayload): Promise<RecordNotificationResult> {
    const supabase = createServiceRoleClient()

    const engine = await authenticateEngineToken(token)
    if (!engine) return { ok: false, status: 401, error: 'Unauthorized' }
    // A white label workspace has no Chief of Staff to hear from, even on a machine that still runs one.
    if (agentKindOfEngineId(payload.agentId) === 'foreman' && !(await workspaceHasChiefOfStaff(engine.workspaceId))) return { ok: true }

    const agent = await notifyingAgent(supabase, engine.workspaceId, payload.agentId)
    // The Chief of Staff's conversations are each member's own: without its row, nothing says whose
    // this one is, and it is dropped rather than sent to the whole workspace.
    if (!agent && agentKindOfEngineId(payload.agentId) === 'foreman') return { ok: true }
    // The Chief of Staff is no coworker a webhook can name. After the response: the engine waits for it.
    if (agent && agent.kind !== 'foreman') after(() => emitNotificationWebhooks(engine.workspaceId, agent, payload))

    if (payload.event === 'agent.session.created') {
        if (agent?.kind === 'foreman') await openForemanSession(engine, payload)
        else if (agent?.id && payload.sessionId) await mirrorSession(supabase, engine.workspaceId, agent.id, payload)
        return { ok: true }
    }

    const kind = storedKind(payload)
    if (!kind) return { ok: true }
    const notification: StoredNotification = { ...payload, kind }

    // A stopped run still has to clear the conversation's "working" state, but it is not news: the
    // person who pressed Stop does not need "Run finished" in their inbox and in their mailbox. Nor
    // does a run paused on its plan: the chat says when it carries on, and nothing failed.
    if (isCancelled(notification) || limitResumesAt(notification)) {
        await applySessionStatus(supabase, agent ?? null, notification)
        return { ok: true }
    }
    if (isQuietCompletion(notification)) {
        await resolveIncidents(supabase, resolvedIncidentKeysFor({ event: notification.event, kind: notification.kind, agentId: notification.agentId, source: notification.source, metadata: notification.metadata, sessionId: notification.sessionId }))
        if (agent) after(() => alertOnRunEnd(engine.workspaceId, { agent, event: notification.event, failed: false, engineSessionId: notification.sessionId ?? null, metadata: notification.metadata ?? null }))
        return { ok: true }
    }
    // What the apps and the notification rules call this coworker.
    const address = agent ? agentAddress(agent) : null

    const audience = await resolveAudience(supabase, engine.workspaceId, agent ? { ...agent, address: agentAddress(agent) } : null, notification)
    const recipients = computeRecipients(audience.event, audience.members)

    const { data: stored, error } = await supabase.from('notifications').insert<NotificationInsert>({
        workspace_id: engine.workspaceId,
        space_id: agent?.space_id ?? null,
        agent_id: agent?.id ?? null,
        engine_agent_id: notification.agentId,
        engine_session_id: notification.sessionId ?? null,
        engine_run_id: notification.runId ?? null,
        event: notification.event,
        kind: notification.kind,
        source: audience.source,
        message: notification.message,
        metadata: toJson(notification.metadata ?? null),
        recipients: toJson(recipients),
        notified_at: notification.timestamp,
    })
        .select('id')
        .single()
    if (error || !stored) return { ok: false, status: 500, error: 'Failed to store notification' }

    // The engine is the source of truth for run completion. Mirror it onto the session
    // status so the UI unsticks from 'working' even when the SSE stream was cut. Best-effort.
    await applySessionStatus(supabase, agent ?? null, notification)
    // After the response: a model call must not hold the engine's webhook open.
    after(() => retitleAutomatedRun(supabase, agent?.id ?? null, notification))
    const reply = agentReplyOf(notification)
    const agentId = agent?.id
    const engineSessionId = notification.sessionId
    if (reply && agentId && engineSessionId) after(() => recordAgentReply(agentId, engineSessionId, reply))

    // After the response, like the rest: the alerts a member set count the rows just written.
    if (agent && isRunCompletion(notification.event) && (notification.kind === 'error' || notification.kind === 'done')) after(() => alertOnRunEnd(engine.workspaceId, { agent, event: notification.event, failed: notification.kind === 'error', engineSessionId: notification.sessionId ?? null, metadata: notification.metadata ?? null }))

    // A run of the Chief of Staff says nothing about whether the team the workspace hired is put to use.
    if (agent?.kind !== 'foreman') await reportChatRun(engine.workspaceId, agent?.id ?? notification.agentId, notification)

    // Best-effort: a delivery failure must never fail the webhook, the notification is already
    // stored.
    await emailIncidents(supabase, { workspaceId: engine.workspaceId, notificationId: stored.id, agentId: address, boardAgentId: agent?.space_id ? agent.id : null, agentName: agent?.name ?? 'your coworker', notification, recipients, members: audience.members })
    const provider = typeof notification.metadata?.provider === 'string' ? notification.metadata.provider : null
    // Both after the response: they ask the machine that is waiting for it.
    if (notification.kind === 'error' && notification.metadata?.errorCode === RUN_ERROR_CODES.unauthorized) after(() => alertSignedOutAccounts(engine.workspaceId, provider))
    if (notification.kind === 'done' && isRunCompletion(notification.event) && provider && provider !== RERUN_CONNECTION_ID) after(() => closeReconnectedAccounts(engine.workspaceId, provider))
    // A conversation started in Slack answers there too, from the coworker's own app.
    const conversationId = audience.conversationId
    if (agent && conversationId) after(() => relayToSlack(supabase, { workspaceId: engine.workspaceId, agent: { id: agent.id, engine_agent_id: payload.agentId }, conversationId, notification }).catch(err => console.error('[apps:slack] the answer did not reach Slack', err)))
    if (!isSilentRoutineEnd(notification)) {
        const sourceKey = incidentKeyFor({ event: notification.event, kind: notification.kind, agentId: notification.agentId, source: notification.source, metadata: notification.metadata, sessionId: notification.sessionId })
        await pushNotification(supabase, { workspaceId: engine.workspaceId, agentId: address, agentName: agent?.name ?? 'your coworker', conversationId: audience.conversationId, sourceKey, notification, recipients, members: audience.members, notificationIds: Object.fromEntries(Object.keys(recipients).map(userId => [userId, stored.id])) })
    }

    return { ok: true }
}

async function emitNotificationWebhooks(workspaceId: number, agent: { id: string }, payload: NotificationPayload): Promise<void> {
    if (!(await workspaceHasWebhooks(workspaceId))) return
    const origin = await webhookOrigin(workspaceId)
    for (const event of webhookEventsOfNotification(payload, agent, origin)) await emitWebhookEvent(workspaceId, event)
}

// Chat runs only: schedules and triggers run on their own and say nothing about whether someone is
// getting value out of the product. Captured here rather than in the browser because the lead's
// first run is started by the server, and ends whether or not a tab is still watching it.
async function reportChatRun(workspaceId: number, agentId: string, notification: StoredNotification): Promise<void> {
    if (notification.event !== 'agent.message.completed' || (notification.kind !== 'done' && notification.kind !== 'error')) return
    try {
        const metadata = notification.metadata ?? {}
        // The organization that runs the workspace at work is no use of it by its own people.
        if (metadata.authorId === ORGANIZATION_AUTHOR_ID) return
        // Credited to the member who sent the message. An engine that predates `authorId`, or a run
        // rebuilt at boot, names nobody and falls back to the owner.
        const author = typeof metadata.authorId === 'string' ? await resolveWorkspaceMemberEmail(workspaceId, metadata.authorId) : null
        const person = author ?? (await resolveWorkspaceOwner(workspaceId))?.email
        if (!person) return
        const props = {
            agent_id: agentId,
            workspace_id: workspaceId,
            session_id: notification.sessionId ?? undefined,
            run_id: notification.runId ?? undefined,
            steps: typeof metadata.stepCount === 'number' ? metadata.stepCount : undefined,
            model: typeof metadata.model === 'string' ? metadata.model : undefined,
            cost_micros: typeof metadata.costMicros === 'number' ? metadata.costMicros : undefined,
        }
        const uuid = notification.runId ? deterministicUuid(`run:${notification.runId}`) : undefined
        if (notification.kind === 'done') {
            await captureServer(person, 'agent_run_completed', props, { uuid })
            return
        }
        const errorCode = typeof metadata.errorCode === 'string' ? metadata.errorCode : 'run_error'
        // The browser sees the same 402 in its stream and already reports it, along with the budget
        // refusals raised before any run exists: budget is the client's, whichever way it hit.
        if (errorCode === RERUN_BUDGET_ERROR_CODE) return
        await captureServer(person, 'agent_run_failed', { ...props, error_type: errorCode }, { uuid })
    } catch (err) {
        console.error('[notification] failed to report the run to analytics', err)
    }
}

// A session the dashboard never opened: a schedule, a trigger, or one agent calling another. It has
// to exist before the run reports anything, because a run that stops on a HITL call carries its
// `awaiting_*` state through this row alone. Same write as the one the hub makes when it starts a
// run itself, hence the shared helper: there is one way to mirror an engine session, not two.
async function mirrorSession(supabase: ServiceRoleClient, workspaceId: number, agentId: string, payload: NotificationPayload): Promise<void> {
    if (!payload.sessionId) return
    try {
        const { data: origin } = payload.originAgentId ? await selectMaybeSingle(supabase, 'agents', ['id'] as const, { workspace_id: workspaceId, engine_agent_id: payload.originAgentId }) : { data: null }
        const rowId = await ensureSessionRow(agentId, payload.sessionId, payload.title ?? 'Scheduled run', { status: 'working', source: (payload.source ?? 'schedule') as SessionSource, originAgentId: origin?.id ?? null })
        // A coworker called on a member's behalf works for them: what it stops on reaches them, followed or not.
        const authorId = typeof payload.metadata?.authorId === 'string' ? payload.metadata.authorId : null
        const author = rowId && authorId ? await memberActor(workspaceId, authorId) : null
        if (author) await recordSessionParticipant(rowId, participantIdOf(author))
    } catch (err) {
        console.error('[notification] failed to create session', err)
    }
}

// A session the engine opened on its own for the Chief of Staff is a routine of its own, or a
// check-in that decided to speak: either way it becomes a thread of the member who reads it, the
// second one waiting to be read. What its runs say then takes the way of every coworker's.
async function openForemanSession(engine: { workspaceId: number }, payload: NotificationPayload): Promise<void> {
    if (isCheckinAnnouncement(payload)) return openCheckinThread(engine.workspaceId, payload)
    if (!payload.sessionId) return
    // A coworker that called it on someone's behalf: the thread is that member's, while they still are one.
    const authorId = typeof payload.metadata?.authorId === 'string' ? payload.metadata.authorId : null
    const author = authorId ? await memberActor(engine.workspaceId, authorId).catch(() => null) : null
    await openForemanRoutineThread(engine.workspaceId, payload.sessionId, payload.title ?? 'Scheduled run', author ? { userId: authorId, status: 'working' } : undefined, (payload.source ?? 'schedule') as SessionSource)
}

// The coworker the engine speaks for. The Chief of Staff's row is written with its workspace, and
// again here if it ever went missing.
async function notifyingAgent(supabase: ServiceRoleClient, workspaceId: number, engineAgentId: string): Promise<{ id: string; name: string; space_id: string | null; kind: AgentKind } | null> {
    if (agentKindOfEngineId(engineAgentId) === 'foreman') {
        const rowId = await ensureForemanAgentRow(supabase, workspaceId).catch((err: unknown) => {
            console.error('[notification] no row for the Chief of Staff', err)
            return null
        })
        if (!rowId) return null
        return (await selectMaybeSingle(supabase, 'agents', ['id', 'name', 'space_id', 'kind'] as const, { id: rowId })).data
    }
    return (await selectMaybeSingle(supabase, 'agents', ['id', 'name', 'space_id', 'kind'] as const, { workspace_id: workspaceId, engine_agent_id: engineAgentId })).data
}

// A run of a paused conversation, the engine's own once the plan reset or one someone started: the
// pause is over, and the conversation works again, which the chat attaches to. Only a paused row
// matches. The engine waits for this start to be delivered before such a run goes on, so a new pause
// of that same run always lands after it.
export async function liftLimitPause(workspaceId: number, engineAgentId: string, engineSessionId: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const agent = await notifyingAgent(supabase, workspaceId, engineAgentId)
    if (!agent) return
    const { data: updated, error } = await supabase.from('sessions').update<SessionUpdate>({ status: 'working', limit_resumes_at: null }).eq('agent_id', agent.id).eq('engine_session_id', engineSessionId).not('limit_resumes_at', 'is', null).select('id')
    if (error) console.error('[notification] failed to lift the paused session', error)
    if (agent.kind === 'foreman') for (const row of updated ?? []) await copyToShippedForemanRow(row.id)
}

async function applySessionStatus(supabase: ServiceRoleClient, agent: { id: string; kind: AgentKind } | null, notification: StoredNotification): Promise<void> {
    const status = completionStatus(notification)
    const agentId = agent?.id
    if (!status || !agentId || !notification.sessionId) return
    try {
        // An archived conversation stays idle: the end of the run its archiving stopped must not bring
        // it back among what waits on someone.
        let query = supabase.from('sessions').update<SessionUpdate>({ status, limit_resumes_at: limitResumesAt(notification) }, { count: 'exact' }).eq('agent_id', agentId).eq('engine_session_id', notification.sessionId).is('archived_at', null)
        // The other awaiting_* states hold because the run stopped on them and never emitted its
        // `done`. An `info` notification does not stop the run, so that `done` does arrive, seconds
        // later: without this guard it would clear the acknowledgement the notification just asked for.
        if (status === 'idle') query = query.neq('status', 'awaiting_ack')
        const { data: updated, error, count } = await query.select('id')
        if (error) console.error('[notification] failed to update session status', error)
        if (agent.kind === 'foreman') for (const row of updated ?? []) await copyToShippedForemanRow(row.id)
        // Postgres does not fail an UPDATE that matches nothing, so an unmirrored session would
        // silently keep whatever status it ends up with.
        else if (count === 0 && status !== 'idle') console.warn('[notification] no session row for', { agentId, engineSessionId: notification.sessionId, status })
        if (agent.kind !== 'foreman' && endsWell(notification)) await releaseEarlierErrors(supabase, agentId)
    } catch (err) {
        console.error('[notification] failed to update session status', err)
    }
}

// An error says how a coworker is doing only while it is the last thing it did, as the Chief of Staff
// reads it (teamMemberStatus): a run that ended well puts its conversations in error behind it, which
// would otherwise stay red until someone opened each of them (RER-884). The Chief of Staff keeps its
// own: each conversation of its is one member's, and another member's run says nothing about it.
async function releaseEarlierErrors(supabase: ServiceRoleClient, agentId: string): Promise<void> {
    const { error } = await supabase.from('sessions').update<SessionUpdate>({ status: 'idle' }).eq('agent_id', agentId).eq('status', 'error')
    if (error) console.error('[notification] failed to release the earlier errors', error)
}

// A schedule or a trigger opens its session under the routine's name, and every run of it would
// read the same in the list. Once over, the session is titled after what the run did, the routine's
// name kept in `automation_name`. A session someone renamed keeps the name they gave it.
// Best-effort: on any failure the session keeps the routine's name.
async function retitleAutomatedRun(supabase: ServiceRoleClient, agentId: string | null, notification: StoredNotification): Promise<void> {
    const run = automatedRunReport(notification)
    if (!run || !agentId || !notification.sessionId) return
    try {
        const { data: session } = await selectMaybeSingle(supabase, 'sessions', ['id', 'title', 'automation_name'] as const, { agent_id: agentId, engine_session_id: notification.sessionId })
        if (!session) return
        const routineName = session.automation_name ?? session.title
        const generated = run.report ? await generateRunTitle(routineName, run.report, run.failed) : null
        const renamed = session.title !== seedSessionTitle(routineName)
        const { error } = await supabase
            .from('sessions')
            .update<SessionUpdate>({ automation_name: routineName, outcome: automatedRunOutcome(run.failed, generated?.nothingToReport ?? false), ...(generated && !renamed && { title: generated.title }) })
            .eq('id', session.id)
        if (error) console.error('[notification] failed to retitle the run', error)
    } catch (err) {
        console.error('[notification] failed to retitle the run', err)
    }
}

type Audience = { event: RoutedEvent; source: SessionSource | null; members: RoutedMember[]; conversationId: string | null }

// Who the notification is about: the member who started the run, whoever wrote in its conversation,
// and the source that tells a cron from a chat. Every id is checked against the workspace members
// who reach the coworker's Box, so an engine can never route a notification to someone outside it,
// nor to a member the Box is closed to.
async function resolveAudience(supabase: ServiceRoleClient, workspaceId: number, agent: { id: string; space_id: string | null; kind: AgentKind; address: string } | null, notification: StoredNotification): Promise<Audience> {
    const agentId = agent?.id ?? null
    const [{ data: session }, { data: memberships }] = await Promise.all([
        agentId && notification.sessionId ? selectMaybeSingle(supabase, 'sessions', ['id', 'source', 'owner_user_id'] as const, { agent_id: agentId, engine_session_id: notification.sessionId }) : Promise.resolve({ data: null }),
        selectWorkspaceMembers(supabase, ['user_id', 'role', 'box_scope'] as const, { workspace_id: workspaceId }),
    ])
    // A conversation held by one member is theirs alone, and a run of a coworker whose conversations
    // are private reaches nobody when the hub does not know whose it is.
    const reaching =
        agent && agentKindPolicy(agent.kind).conversations === 'per-member'
            ? (memberships ?? []).filter(m => m.user_id === session?.owner_user_id)
            : await membersReachingBox(supabase, workspaceId, agent?.space_id ?? null, memberships ?? [])
    const memberIds = new Set(reaching.map(m => m.user_id))
    const [{ data: participants }, members] = await Promise.all([
        session ? selectMany(supabase, 'session_participants', ['user_id'] as const, { session_id: session.id }, { column: 'last_message_at', ascending: false }) : Promise.resolve({ data: [] }),
        // Unread settings reach nobody: the account's in their place would send what a workspace turned
        // off, and the owner's follow below would write them over its settings there.
        readMembersNotificationPrefs(supabase, workspaceId, [...memberIds]).catch((err: unknown): RoutedMember[] => {
            console.error('[notification] failed to read the settings of the members', workspaceId, err)
            return []
        }),
    ])

    const claimed = notification.metadata?.authorId
    // The member a coworker was called for hears of it where it stops on them. The end of a run nobody
    // wrote is the news of whoever follows the coworker, as it was before the call made them a participant.
    const calledRunEnd = session?.source === 'agent' && isRunCompletion(notification.event) && typeof claimed !== 'string'
    const participantIds = calledRunEnd ? [] : (participants ?? []).map(p => p.user_id).filter(id => memberIds.has(id))
    // A question or a heads-up names nobody on older engines: the last one to write is who is waiting,
    // and in a conversation one member holds, that member.
    const owner = session?.owner_user_id && memberIds.has(session.owner_user_id) ? session.owner_user_id : null
    // A run of the team of the organization that runs the workspace is nobody's here, and no run left
    // unattended either: whoever follows the coworker did not ask for it.
    const authorId = claimed === ORGANIZATION_AUTHOR_ID || (typeof claimed === 'string' && memberIds.has(claimed)) ? claimed : (participantIds[0] ?? owner)
    // An event without a source is a HITL stop or a notify_user: the session knows what started it.
    const source = (notification.source ?? session?.source ?? null) as SessionSource | null

    const slug = notification.metadata?.scheduleSlug ?? notification.metadata?.triggerSlug
    const event: RoutedEvent = { agentId: agent?.address ?? null, kind: notification.kind, source, authorId, participantIds, taskSlug: typeof slug === 'string' ? slug : null }
    return { event, source, members: await withOwnerFollow(workspaceId, event, members), conversationId: session?.id ?? null }
}

// A cron written before authors were recorded reaches the owner, who keeps following it from then on.
async function withOwnerFollow(workspaceId: number, event: RoutedEvent, members: RoutedMember[]): Promise<RoutedMember[]> {
    if (!event.agentId || !needsOwnerFollow(event, members)) return members
    try {
        const owner = await resolveWorkspaceOwner(workspaceId)
        const member = owner && members.find(m => m.id === owner.userId)
        if (!member) return members
        const prefs = normalizeNotificationPrefs(member.prefs)
        const followed = { ...prefs, coworkers: { ...prefs.coworkers, [event.agentId]: { ...coworkerRuleOf(prefs, event.agentId), follow: true } } }
        await writeNotificationPrefs(member.id, workspaceId, followed)
        return members.map(m => (m.id === member.id ? { ...m, prefs: followed } : m))
    } catch (err) {
        console.error('[notification] failed to hand the scheduled task to the owner', err)
        return members
    }
}

type IncidentContext = {
    workspaceId: number
    notificationId: string
    // What the notification rules call the coworker, and its tile when it has one on the board.
    agentId: string | null
    boardAgentId: string | null
    agentName: string
    notification: StoredNotification
    recipients: NotificationRecipients
    members: RoutedMember[]
}

// One email when something needs a recipient who is away, then nothing on that source until it
// works again. Someone with the app open already got the toast.
async function emailIncidents(supabase: ServiceRoleClient, context: IncidentContext): Promise<void> {
    const { notification } = context
    try {
        const keyInput = { event: notification.event, kind: notification.kind, agentId: notification.agentId, source: notification.source, metadata: notification.metadata, sessionId: notification.sessionId }
        if (notification.kind === 'done' && isRunCompletion(notification.event)) {
            await resolveIncidents(supabase, resolvedIncidentKeysFor(keyInput))
            return
        }
        const { kind } = notification
        if (!isUrgentKind(kind) || !holdsARun(notification)) return
        // A failure that has an alert of its own keeps its in-app row but never emails per occurrence.
        if (suppressesErrorEmail(kind, notification.metadata)) return

        const prefsOf = new Map(context.members.map(m => [m.id, m.prefs]))
        const wanting = Object.entries(context.recipients).flatMap(([userId, reason]) => (wantsIncidentEmail(prefsOf.get(userId), reason, kind, context.agentId) ? [{ userId, reason }] : []))
        if (!wanting.length) return

        const now = new Date()
        const presence = await loadPresence(supabase, wanting.map(w => w.userId))
        const online = new Set(presence.filter(row => isPresent(row.last_seen_at, now)).map(row => row.user_id))
        const away = wanting.filter(w => !online.has(w.userId))
        if (!away.length) return

        const key = incidentKeyFor(keyInput)
        const brand = await workspaceBrand(context.workspaceId)
        const content = lazyContent(supabase, context, kind, brand)
        const results = await Promise.allSettled(away.map(({ userId, reason }) => emailIncident(supabase, context, { kind, key, userId, reason, now, content, brand })))
        for (const result of results) if (result.status === 'rejected') console.error('[notification] failed to email a recipient of the incident', result.reason)
    } catch (err) {
        console.error('[notification] failed to email the incident', err)
    }
}

type IncidentEmail = { kind: IncidentKind; key: string; userId: string; reason: NotificationReason; now: Date; content: () => Promise<IncidentContent>; brand: Brand }

async function emailIncident(supabase: ServiceRoleClient, context: IncidentContext, { kind, key, userId, reason, now, content, brand }: IncidentEmail): Promise<void> {
    const recipient = await loadEmailRecipient(supabase, userId)
    if (!recipient) return
    const { data: opened, error } = await supabase.rpc('open_notification_incident', { p_user_id: userId, p_source_key: key })
    if (error) throw new Error(error.message)
    if (!opened) return

    // An incident stays open only once its email has left: otherwise the next failure on the source
    // would find it taken and the recipient would never hear of it.
    const send = async () => {
        const { app, look, board } = await content()
        const appUrl = brandAppUrl(brand)
        const locale = await recipientLocale(supabase, userId, context.workspaceId)
        const [boardUrl, portraitUrl] = await Promise.all([board, context.agentId ? emailPortrait({ agentId: context.agentId, name: context.agentName, look }, locale, BANNER_WARM_INLINE_MS, brand) : undefined])
        const { ok } = await sendNotificationEmail({
            to: recipient.email,
            kind,
            agentName: context.agentName,
            message: incidentMessage(context.notification, await translatorFor(locale, 'chatErrors', brand.name)),
            app,
            opensConversation: opensConversation(context.notification),
            reason: emailReasonSentence(reason, context.agentName, emailTranslator(locale, brand.name)),
            portraitUrl,
            boardUrl,
            conversationUrl: brandNotificationUrl(context.notificationId, context.workspaceId, brand),
            unsubscribeUrl: buildUnsubscribeUrl(userId, appUrl, 'runs'),
            locale,
            brand,
        })
        return ok
    }
    if (!(await attempted(() => sendWithinCap(supabase, { notificationId: context.notificationId, workspaceId: context.workspaceId, kind, key, userId, now }, send)))) await dropIncident(supabase, userId, key)
}

async function resolveIncidents(supabase: ServiceRoleClient, keys: string[]): Promise<void> {
    for (const key of keys) {
        const { error } = await supabase.rpc('resolve_notification_incidents', { p_source_key: key })
        if (error) console.error('[notification] failed to close an incident', error)
    }
}

type IncidentContent = { app: string | undefined; look: CoworkerLook | null; board: Promise<string | undefined> }

// The same picture and the same words of the catalog whoever the notification goes to, read by the
// first email that leaves.
function lazyContent(supabase: ServiceRoleClient, context: IncidentContext, kind: IncidentKind, brand: Brand): () => Promise<IncidentContent> {
    let content: Promise<IncidentContent> | undefined
    return () => (content ??= loadContent(supabase, context, kind, brand))
}

async function loadContent(supabase: ServiceRoleClient, { workspaceId, boardAgentId, agentId, notification }: IncidentContext, kind: IncidentKind, brand: Brand): Promise<IncidentContent> {
    const awaited = kind === 'connector' ? awaitedApp(notification) : {}
    const [catalog, { data: agent }] = await Promise.all([
        awaited.slug ? loadServiceCatalog(supabase, [awaited.slug]) : null,
        agentId && agentId !== FOREMAN_AGENT_ID ? selectMaybeSingle(supabase, 'agents', ['look'] as const, { id: agentId }) : { data: null },
    ])
    // The Chief of Staff stands on no board: its email opens on the usual banner.
    const scene = boardAgentId ? coworkerAlertBoard(supabase, workspaceId, boardAgentId, ALERT_STATE_OF_KIND[kind], awaited.slug) : null
    return { app: awaited.name ?? (awaited.slug ? catalog?.get(awaited.slug)?.name : undefined), look: parseCoworkerLook(agent?.look), board: alertBanner(scene, BANNER_WARM_INLINE_MS, brand) }
}

async function dropIncident(supabase: ServiceRoleClient, userId: string, key: string): Promise<void> {
    const { error } = await supabase.from('notification_incidents').delete().eq('user_id', userId).eq('source_key', key)
    if (error) console.error('[notification] failed to drop an incident nobody was emailed about', error)
}
