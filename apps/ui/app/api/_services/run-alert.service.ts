import 'server-only'
import { buildUnsubscribeUrl, pushNotification } from '@rerun/cloud/email'
import type { SupabaseClient } from '@supabase/supabase-js'

import { membersReachingBox } from '@/app/api/_auth/box-reach'
import { selectWorkspaceMembers } from '@/app/api/_auth/workspace-members'
import type { Database, Json } from '@/app/api/database.types'
import { brandAppUrl, brandNotificationUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { loadEmailRecipient } from '@/lib/email/recipient'
import { recipientLocale } from '@/lib/i18n/recipient-locale'
import { translatorFor } from '@/lib/i18n/server-translator'
import { noticeText, type NoticeCopy } from '@/lib/notifications/notice-copy'
import type { NotificationRecipients } from '@/lib/notifications/routing'
import { alertCovers, failuresCrossed, normalizeRunAlerts, overdueRequests, RUN_ALERT_EVENT, type RunAlert, type RunAlertFiring, type RunAlertKind, type WaitingRequest } from '@/lib/notifications/run-alerts'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { inBatches, selectAll, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { toJson } from '@rerun/db/json'

import { sendRunAlertEmail } from './email.service'
import { sendWithinCap } from './email-cap.service'
import { readMembersNotificationPrefs } from '@/app/api/_services/notification-prefs.service'

type Client = SupabaseClient<Database>
type NotificationInsert = Database['public']['Tables']['notifications']['Insert']
type Membership = { user_id: string; role: Database['public']['Enums']['workspace_role']; box_scope: string; run_alerts: Json }

const HOUR_MS = 3_600_000

export const RUN_END_EVENTS = ['agent.message.completed', 'agent.schedule.completed', 'agent.trigger.completed']

export const ROUTINE_END_EVENTS = ['agent.schedule.completed', 'agent.trigger.completed']

const WAITING_STATUSES = ['awaiting_approval', 'awaiting_question'] as const

// A request older than this is left alone: whoever set an alert has long heard of it.
const REQUEST_LOOKBACK_MS = 30 * 24 * HOUR_MS

// The streak of a routine for one alert lives in `notification_incidents`: opened by its first failure,
// closed by any run that works, the silent ones of a script included, which leave no row to count.
const STREAK_PREFIX = 'run-alert:'

export type Coworker = { id: string; name: string; space_id: string | null }

export type RunEndAlertInput = {
    agent: { id: string; name: string; space_id: string | null; kind: string }
    event: string
    failed: boolean
    engineSessionId: string | null
    metadata: Record<string, unknown> | null
}

type Routine = { field: 'scheduleSlug' | 'triggerSlug'; slug: string; name: string }

export function routineOf(event: string, metadata: Record<string, unknown> | null): Routine | null {
    const field = event === 'agent.schedule.completed' ? 'scheduleSlug' : event === 'agent.trigger.completed' ? 'triggerSlug' : null
    const slug = field ? metadata?.[field] : null
    if (!field || typeof slug !== 'string' || !slug) return null
    const name = typeof metadata?.sourceName === 'string' && metadata.sourceName ? metadata.sourceName : slug
    return { field, slug, name }
}

const streakSuffix = (agentId: string, routine: Routine) => `${agentId}:${routine.field}:${routine.slug}`

const escapeLike = (value: string) => value.replace(/[\\%_]/g, char => `\\${char}`)

/**
 * A run ended: the alerts on failed runs and on routines of the members who see this coworker are
 * checked, and a run that worked closes the streak of its routine. Never throws: the run is already recorded.
 */
export async function alertOnRunEnd(workspaceId: number, end: RunEndAlertInput): Promise<void> {
    try {
        if (end.agent.kind === 'foreman') return
        const supabase = createServiceRoleClient()
        const routine = routineOf(end.event, end.metadata)
        if (!end.failed) {
            if (routine) await closeStreaks(supabase, end.agent.id, routine)
            return
        }
        const { data: members } = await selectWorkspaceMembers(supabase, ['user_id', 'role', 'box_scope', 'run_alerts'] as const, { workspace_id: workspaceId })
        const watching = (members ?? []).filter(member => alertsOf(member, ['failures', 'routine']).some(alert => alertCovers(alert, end.agent.id)))
        const reaching = await membersReachingBox(supabase, workspaceId, end.agent.space_id, watching)
        if (!reaching.length) return

        const coworkers = await workspaceCoworkers(supabase, workspaceId)
        const reached = await coworkersReachedBy(supabase, workspaceId, coworkers, reaching)
        const names = new Map(coworkers.map(coworker => [coworker.id, coworker.name]))
        const conversation = end.engineSessionId ? { agentId: end.agent.id, engineSessionId: end.engineSessionId } : null
        const now = Date.now()
        for (const member of reaching) {
            for (const alert of alertsOf(member, ['failures', 'routine'])) {
                if (!alertCovers(alert, end.agent.id)) continue
                const check = alert.kind === 'failures' ? checkFailures(supabase, workspaceId, alert, reached.get(member.user_id) ?? new Set(), now) : routine ? checkRoutine(supabase, workspaceId, member.user_id, alert, end, routine) : null
                const firing = await check?.catch((err: unknown) => {
                    console.error('[run-alert] failed to check an alert', alert.id, err)
                    return null
                })
                if (firing) await fire(supabase, workspaceId, member.user_id, alert, { ...firing, conversation }, names)
            }
        }
    } catch (err) {
        console.error('[run-alert] failed to check the alerts of a run', workspaceId, end.agent.id, err)
    }
}

type Firing = { count: number; agentIds: string[]; routine?: string; requestIds?: string[]; conversation: RunAlertFiring['conversation'] }

async function checkFailures(supabase: Client, workspaceId: number, alert: RunAlert, reached: Set<string>, now: number): Promise<Omit<Firing, 'conversation'> | null> {
    const covered = [...reached].filter(agentId => alertCovers(alert, agentId))
    if (!covered.length) return null
    const since = new Date(now - alert.windowHours * HOUR_MS).toISOString()
    const [{ data: failed, error }, { data: last }] = await Promise.all([
        selectAll(supabase, 'notifications', ['agent_id', 'created_at'] as const, { workspace_id: workspaceId, agent_id: covered, kind: 'error', event: RUN_END_EVENTS, created_at: { gte: since } }),
        selectMany(supabase, 'notifications', ['created_at'] as const, { workspace_id: workspaceId, event: RUN_ALERT_EVENT, metadata: { contains: { alertId: alert.id } }, created_at: { gte: since } }, { column: 'created_at', ascending: false }, 1),
    ])
    if (error) throw new Error(error.message)
    const failedAts = (failed ?? []).map(row => Date.parse(row.created_at))
    const lastFiredAt = last?.[0] ? Date.parse(last[0].created_at) : null
    if (!failuresCrossed(alert, failedAts, lastFiredAt, now)) return null
    return { count: failedAts.length, agentIds: [...new Set((failed ?? []).flatMap(row => (row.agent_id ? [row.agent_id] : [])))] }
}

// The failure that opens the streak opens its incident, just after its own row was written: the
// failures counted after it are the rest of the streak.
async function checkRoutine(supabase: Client, workspaceId: number, userId: string, alert: RunAlert, end: RunEndAlertInput, routine: Routine): Promise<Omit<Firing, 'conversation'> | null> {
    const key = `${STREAK_PREFIX}${alert.id}:${streakSuffix(end.agent.id, routine)}`
    const { data: opened, error: openError } = await supabase.rpc('open_notification_incident', { p_user_id: userId, p_source_key: key })
    if (openError) throw new Error(openError.message)
    let streak = 1
    if (!opened) {
        const { data: incident } = await selectMaybeSingle(supabase, 'notification_incidents', ['opened_at'] as const, { user_id: userId, source_key: key, resolved_at: { isNull: true } })
        if (!incident) return null
        const { data: ends, error } = await selectMany(
            supabase,
            'notifications',
            ['kind'] as const,
            { workspace_id: workspaceId, agent_id: end.agent.id, event: end.event, kind: ['done', 'error'], metadata: { contains: { [routine.field]: routine.slug } }, created_at: { gt: incident.opened_at } },
            { column: 'created_at', ascending: false },
            alert.threshold,
        )
        if (error) throw new Error(error.message)
        for (const row of ends ?? []) {
            if (row.kind !== 'error') break
            streak += 1
        }
    }
    return streak === alert.threshold ? { count: streak, agentIds: [end.agent.id], routine: routine.name } : null
}

async function closeStreaks(supabase: Client, agentId: string, routine: Routine): Promise<void> {
    const { data: open } = await selectAll(supabase, 'notification_incidents', ['source_key'] as const, { source_key: { ilike: `${STREAK_PREFIX}%:${escapeLike(streakSuffix(agentId, routine))}` }, resolved_at: { isNull: true } })
    for (const key of new Set((open ?? []).map(incident => incident.source_key))) {
        const { error } = await supabase.rpc('resolve_notification_incidents', { p_source_key: key })
        if (error) console.error('[run-alert] failed to close the streak of a routine', key, error)
    }
}

/**
 * Every 15 minutes: the questions and approvals left waiting past what a member set. One alert per
 * sweep lists them all, and a request is told about once.
 */
export async function sweepWaitingRequests(supabase: Client, now: number = Date.now()): Promise<{ workspaces: number; fired: number }> {
    const { data: members, error } = await selectWorkspaceMembers(supabase, ['workspace_id', 'user_id', 'role', 'box_scope', 'run_alerts'] as const, { run_alerts: { contains: JSON.stringify([{ kind: 'approvals', enabled: true }]) } })
    if (error) throw new Error(error.message)
    const byWorkspace = new Map<number, Membership[]>()
    for (const member of members ?? []) byWorkspace.set(member.workspace_id, [...(byWorkspace.get(member.workspace_id) ?? []), member])
    let fired = 0
    for (const [workspaceId, watching] of byWorkspace) {
        fired += await sweepWorkspace(supabase, workspaceId, watching, now).catch((err: unknown) => {
            console.error('[run-alert] failed to sweep the requests of a workspace', workspaceId, err)
            return 0
        })
    }
    return { workspaces: byWorkspace.size, fired }
}

type WaitingConversation = WaitingRequest & { engineSessionId: string }

async function sweepWorkspace(supabase: Client, workspaceId: number, members: Membership[], now: number): Promise<number> {
    const coworkers = await workspaceCoworkers(supabase, workspaceId)
    if (!coworkers.length) return 0
    const { data: sessions, error } = await selectAll(supabase, 'sessions', ['agent_id', 'engine_session_id'] as const, { agent_id: coworkers.map(coworker => coworker.id), status: [...WAITING_STATUSES], archived_at: { isNull: true } })
    if (error) throw new Error(error.message)
    if (!sessions.length) return 0
    const asks = await requestsOf(supabase, workspaceId, sessions.map(session => session.engine_session_id), now)
    const waiting = new Map<string, WaitingConversation>()
    for (const ask of asks) {
        if (!ask.agent_id || !ask.engine_session_id) continue
        const conversation = `${ask.agent_id}:${ask.engine_session_id}`
        if (!waiting.has(conversation)) waiting.set(conversation, { id: ask.id, agentId: ask.agent_id, engineSessionId: ask.engine_session_id, askedAt: Date.parse(ask.created_at), answeredAt: null })
    }
    const stillWaiting = new Set(sessions.map(session => `${session.agent_id}:${session.engine_session_id}`))
    const requests = [...waiting.entries()].filter(([conversation]) => stillWaiting.has(conversation)).map(([, request]) => request)
    if (!requests.length) return 0

    const reached = await coworkersReachedBy(supabase, workspaceId, coworkers, members)
    const names = new Map(coworkers.map(coworker => [coworker.id, coworker.name]))
    let fired = 0
    for (const member of members) {
        const visible = requests.filter(request => reached.get(member.user_id)?.has(request.agentId))
        for (const alert of alertsOf(member, ['approvals'])) {
            const overdue = overdueRequests(alert, visible, await requestsToldBy(supabase, workspaceId, alert.id, now), now) as WaitingConversation[]
            if (!overdue.length) continue
            const oldest = overdue.reduce((first, request) => (request.askedAt < first.askedAt ? request : first))
            await fire(supabase, workspaceId, member.user_id, alert, { count: overdue.length, agentIds: [...new Set(overdue.map(request => request.agentId))], requestIds: overdue.map(request => request.id), conversation: { agentId: oldest.agentId, engineSessionId: oldest.engineSessionId } }, names)
            fired += 1
        }
    }
    return fired
}

// Newest first across every batch, so the first request seen for a conversation is its latest.
async function requestsOf(supabase: Client, workspaceId: number, engineSessionIds: string[], now: number) {
    const since = new Date(now - REQUEST_LOOKBACK_MS).toISOString()
    const asks: { id: string; agent_id: string | null; engine_session_id: string | null; created_at: string }[] = []
    for (const batch of inBatches(engineSessionIds)) {
        const { data, error } = await selectAll(supabase, 'notifications', ['id', 'agent_id', 'engine_session_id', 'created_at'] as const, { workspace_id: workspaceId, engine_session_id: batch, kind: ['approval', 'question'], created_at: { gte: since } })
        if (error) throw new Error(error.message)
        asks.push(...data)
    }
    return asks.sort((a, b) => b.created_at.localeCompare(a.created_at))
}

// A read that fails throws: an empty set here would tell every request again.
async function requestsToldBy(supabase: Client, workspaceId: number, alertId: string, now: number): Promise<Set<string>> {
    const { data, error } = await selectAll(supabase, 'notifications', ['metadata'] as const, { workspace_id: workspaceId, event: RUN_ALERT_EVENT, metadata: { contains: { alertId } }, created_at: { gte: new Date(now - REQUEST_LOOKBACK_MS).toISOString() } })
    if (error) throw new Error(error.message)
    return new Set(data.flatMap(row => ((row.metadata as { requestIds?: unknown } | null)?.requestIds as string[] | undefined) ?? []))
}

function alertsOf(member: Pick<Membership, 'run_alerts'>, kinds: RunAlertKind[]): RunAlert[] {
    return normalizeRunAlerts(member.run_alerts).filter(alert => alert.enabled && kinds.includes(alert.kind))
}

// The coworkers an alert can count: the Chief of Staff's conversations are each member's own, and stay out.
export async function workspaceCoworkers(supabase: Client, workspaceId: number): Promise<Coworker[]> {
    const { data, error } = await selectAll(supabase, 'agents', ['id', 'name', 'space_id'] as const, { workspace_id: workspaceId, kind: { neq: 'foreman' }, disabled_at: { isNull: true } })
    if (error) throw new Error(error.message)
    return data ?? []
}

// "Counted on the runs you can see": the coworkers of the Boxes each member reaches.
export async function coworkersReachedBy<M extends Pick<Membership, 'user_id' | 'role' | 'box_scope'>>(supabase: Client, workspaceId: number, coworkers: Coworker[], members: M[]): Promise<Map<string, Set<string>>> {
    const reached = new Map(members.map(member => [member.user_id, new Set<string>()]))
    const bySpace = new Map<string | null, string[]>()
    for (const coworker of coworkers) bySpace.set(coworker.space_id, [...(bySpace.get(coworker.space_id) ?? []), coworker.id])
    for (const [spaceId, agentIds] of bySpace) {
        for (const member of await membersReachingBox(supabase, workspaceId, spaceId, members)) for (const agentId of agentIds) reached.get(member.user_id)?.add(agentId)
    }
    return reached
}

function noticeOf(alert: RunAlert, firing: Firing, agent: string | null): NoticeCopy {
    if (alert.kind === 'failures') return { key: 'runAlertFailures', values: { count: firing.count, hours: alert.windowHours, agent: agent ?? 'none' } }
    if (alert.kind === 'routine') return { key: 'runAlertRoutine', values: { count: firing.count, routine: firing.routine ?? '', agent: agent ?? '' } }
    return { key: 'runAlertApprovals', values: { count: firing.count, hours: alert.threshold, agent: agent ?? 'none' } }
}

// The row of the one member who set the alert, their devices, and their mailbox when they asked for it.
async function fire(supabase: Client, workspaceId: number, userId: string, alert: RunAlert, firing: Firing, names: Map<string, string>): Promise<void> {
    const singleAgentId = firing.agentIds.length === 1 ? firing.agentIds[0] : null
    const agentName = singleAgentId ? (names.get(singleAgentId) ?? null) : null
    const notice = noticeOf(alert, firing, agentName)
    const message = noticeText({ message: '', metadata: { notice } }, await translatorFor('en', 'notifications.notices'))
    const kind = alert.kind === 'approvals' ? 'approval' : 'error'
    const recipients: NotificationRecipients = { [userId]: 'workspace' }
    const notifiedAt = new Date().toISOString()
    const metadata = { alertId: alert.id, alertKind: alert.kind, conversation: firing.conversation, ...(firing.requestIds && { requestIds: firing.requestIds }), notice }
    const { data: stored, error } = await supabase
        .from('notifications')
        .insert<NotificationInsert>({ workspace_id: workspaceId, space_id: null, agent_id: singleAgentId, engine_agent_id: null, event: RUN_ALERT_EVENT, kind, message, metadata: toJson(metadata), recipients, notified_at: notifiedAt })
        .select('id')
        .single()
    if (error || !stored) throw new Error(error?.message ?? 'run alert not stored')

    const [members, { data: session }, brand] = await Promise.all([
        readMembersNotificationPrefs(supabase, workspaceId, [userId]),
        firing.conversation ? selectMaybeSingle(supabase, 'sessions', ['id'] as const, { agent_id: firing.conversation.agentId, engine_session_id: firing.conversation.engineSessionId }) : Promise.resolve({ data: null }),
        workspaceBrand(workspaceId),
    ])
    await pushNotification(supabase, {
        workspaceId,
        agentId: singleAgentId,
        agentName: agentName ?? brand.name,
        conversationId: session?.id ?? null,
        sourceKey: `${STREAK_PREFIX}${alert.id}`,
        notification: { event: 'agent.notification', kind, agentId: '', message, metadata: { notice }, timestamp: notifiedAt },
        recipients,
        members,
        notificationIds: { [userId]: stored.id },
    })
    if (alert.email) await emailAlert(supabase, { workspaceId, userId, alert, notice, notificationId: stored.id, kind, brand })
}

type AlertEmail = { workspaceId: number; userId: string; alert: RunAlert; notice: NoticeCopy; notificationId: string; kind: 'error' | 'approval'; brand: Awaited<ReturnType<typeof workspaceBrand>> }

// The daily cap of every email holds.
async function emailAlert(supabase: Client, { workspaceId, userId, alert, notice, notificationId, kind, brand }: AlertEmail): Promise<void> {
    const [{ data: workspace }, recipient] = await Promise.all([selectMaybeSingle(supabase, 'workspaces', ['id'] as const, { id: workspaceId }), loadEmailRecipient(supabase, userId)])
    if (!workspace || !recipient) return
    const locale = await recipientLocale(supabase, userId, workspaceId)
    const sentence = noticeText({ message: '', metadata: { notice } }, await translatorFor(locale, 'notifications.notices', brand.name))
    await sendWithinCap(supabase, { notificationId, workspaceId, kind, key: `${STREAK_PREFIX}${alert.id}`, userId, now: new Date() }, async () => {
        const sent = await sendRunAlertEmail({ to: recipient.email, kind: alert.kind, sentence, url: brandNotificationUrl(notificationId, workspaceId, brand), unsubscribeUrl: buildUnsubscribeUrl(userId, brandAppUrl(brand), 'alerts'), locale, brand })
        return sent.ok
    }).catch((err: unknown) => console.error('[run-alert] failed to email an alert', alert.id, err))
}
