import { FOREMAN_AGENT_ID } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveWorkspaceMemberEmail, resolveWorkspaceOwner } from '@/app/api/_services/workspace-owner.service'
import { ensureSessionRow } from '@/app/api/_services/chat.service'
import { alertSignedOutAccounts, closeReconnectedAccounts, releaseSignedOutSessions } from '@/app/api/_services/ai-account-alert.service'
import { alertLostVaultEntry } from '@/app/api/_services/vault-alert.service'
import { pushNotification, sendNotificationEmail } from '@rerun/cloud/email'
import { loadPresence } from '@/app/api/_services/presence.service'
import { captureServer } from '@rerun/analytics/server'
import { generateRunTitle } from '@/lib/ai/generate-run-title'
import { fakeSupabase, writeMethodOf, type FakeSupabase, type SupabaseCall } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'
import { POST } from './route'
import { forgetMachine } from '@/lib/engine/engine-memory'

vi.mock('@trigger.dev/sdk/v3', async () => (await import('@/test/trigger-sdk')).triggerSdkMock())
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@rerun/analytics/server', () => ({ captureServer: vi.fn(), deterministicUuid: vi.fn((seed: string) => seed) }))
vi.mock('@/app/api/_services/workspace-owner.service', () => ({ resolveWorkspaceOwner: vi.fn().mockResolvedValue(null), resolveWorkspaceMemberEmail: vi.fn().mockResolvedValue(null) }))
vi.mock('@rerun/cloud/billing.server', () => ({ extendTrial: vi.fn(), subscriptionHasCard: vi.fn() }))
vi.mock('@/app/api/_services/chat.service', () => ({ ensureSessionRow: vi.fn() }))
vi.mock('@/app/api/_services/presence.service', () => ({ loadPresence: vi.fn().mockResolvedValue([]) }))
vi.mock('@rerun/cloud/email', () => ({ sendNotificationEmail: vi.fn(), BANNER_WARM_INLINE_MS: 0, alertBanner: vi.fn(async () => undefined), emailPortrait: vi.fn(async () => undefined), buildUnsubscribeUrl: (userId: string) => `https://app.rerun.build/unsubscribe?u=${userId}`, pushNotification: vi.fn() }))
vi.mock('@/lib/og/alert-crew', () => ({ coworkerAlertBoard: vi.fn(async () => null) }))
vi.mock('@/app/api/_services/vault-alert.service', () => ({ alertLostVaultEntry: vi.fn() }))
vi.mock('@/app/api/_services/ai-account-alert.service', () => ({ alertSignedOutAccounts: vi.fn(), closeReconnectedAccounts: vi.fn(), releaseSignedOutSessions: vi.fn() }))
vi.mock('@rerun/cloud/engines', () => ({ claimPoolEngine: vi.fn() }))
const afterTasks = vi.hoisted(() => [] as Promise<unknown>[])
vi.mock('next/server', async importOriginal => ({ ...(await importOriginal<typeof import('next/server')>()), after: (task: () => Promise<unknown>) => void afterTasks.push(task()) }))
vi.mock('@/lib/ai/generate-run-title', () => ({ generateRunTitle: vi.fn() }))
// The session is retitled after the response, so a test reads it once those tasks settled.
const afterResponse = () => Promise.all(afterTasks.splice(0))
vi.mock('@/app/api/_services/capacity.service', () => ({ assertEngineEntitlement: vi.fn() }))
vi.mock('@/lib/engine/client', () => ({ listConnections: vi.fn(), listSchedules: vi.fn() }))
const BOX_KEY = 'box-key-of-workspace-7'
const WORKSPACE_ID = 7
const OTHER_WORKSPACE_ID = 99

type AgentRow = { id: string; name: string; space_id: string | null; kind: 'coworker' | 'foreman'; workspace_id: number; engine_agent_id: string }

const AGENTS: AgentRow[] = [
    { id: 'agent-own', name: 'Scout', space_id: 'space-1', kind: 'coworker', workspace_id: WORKSPACE_ID, engine_agent_id: 'engine-own' },
    { id: 'agent-foreign', name: 'Spy', space_id: 'space-9', kind: 'coworker', workspace_id: OTHER_WORKSPACE_ID, engine_agent_id: 'engine-foreign' },
    { id: 'agent-cos', name: 'Chief of Staff', space_id: null, kind: 'foreman', workspace_id: WORKSPACE_ID, engine_agent_id: FOREMAN_AGENT_ID },
]

function eqValue(calls: readonly SupabaseCall[], column: string): unknown {
    return calls.find(call => call.method === 'eq' && call.args[0] === column)?.args[1]
}

const MEMBERS = ['user-1', 'user-2']
let session: { id: string; source: string; title?: string; automation_name?: string | null; owner_user_id?: string | null } | null = null
let participants: string[] = []
let prefsOf: Record<string, unknown> = {}
// A member's own settings in this workspace, over the account's.
let memberPrefsOf: Record<string, unknown> = {}
// The read of the members' own settings answers an error.
let memberPrefsReadFails = false
let incidentOpens = true
let resolvedUsers: string[] = []
// The emails of the day, the one about to leave included.
let sentToday = 1
let authUser: Record<string, unknown> = {}
let blockedDomain = false

function resolve(table: string, calls: readonly SupabaseCall[]) {
    if (table === 'engine_pool') {
        if (eqValue(calls, 'engine_api_key') !== BOX_KEY) return { data: null }
        return { data: { claimed_by_workspace_id: WORKSPACE_ID, workspace: { id: WORKSPACE_ID } } }
    }
    if (table === 'agents') {
        // A coworker by its engine id in its workspace, the Chief of Staff by its kind there, or any row by its id.
        const match = AGENTS.find(agent =>
            eqValue(calls, 'id') !== undefined
                ? agent.id === eqValue(calls, 'id')
                : agent.workspace_id === eqValue(calls, 'workspace_id') && (eqValue(calls, 'kind') !== undefined ? agent.kind === eqValue(calls, 'kind') : agent.engine_agent_id === eqValue(calls, 'engine_agent_id')),
        )
        return { data: match ? { id: match.id, name: match.name, space_id: match.space_id, kind: match.kind } : null }
    }
    if (table === 'notifications') return { data: { id: 'notification-1' } }
    if (table === 'sessions' && !writeMethodOf(calls)) return { data: session }
    if (table === 'session_participants') return { data: participants.map(user_id => ({ user_id })) }
    if (table === 'workspace_members') {
        const columns = String(calls.find(call => call.method === 'select')?.args[0] ?? '')
        if (memberPrefsReadFails && columns.includes('notification_prefs') && !columns.includes('role')) return { data: null, error: { message: 'timeout' } }
        const asked = eqValue(calls, 'user_id')
        if (asked) return { data: MEMBERS.includes(asked as string) ? { user_id: asked, notification_prefs: memberPrefsOf[asked as string] ?? null } : null }
        return { data: MEMBERS.map(user_id => ({ user_id, role: 'member', box_scope: 'all', notification_prefs: memberPrefsOf[user_id] ?? null })) }
    }
    if (table === 'spaces') return { data: { workspace_id: WORKSPACE_ID, visibility: 'workspace' } }
    if (table === 'space_members') return { data: [] }
    if (table === 'users' && !writeMethodOf(calls)) {
        const asked = eqValue(calls, 'id')
        if (asked) return { data: { email_notification_prefs: prefsOf[asked as string] ?? null } }
        return { data: MEMBERS.map(id => ({ id, email_notification_prefs: prefsOf[id] ?? null })) }
    }
    if (table === 'rpc:open_notification_incident') return { data: incidentOpens }
    if (table === 'rpc:resolve_notification_incidents') return { data: resolvedUsers }
    if (table === 'rpc:email_domain_is_blocked') return { data: blockedDomain }
    if (table === 'notification_email_dispatches') return writeMethodOf(calls) ? { data: { id: 'dispatch-1' } } : { count: sentToday }
    if (table === 'services') return { data: [{ slug: 'gmail', name: 'Gmail', icon: null, category: 'communication' }] }
    if (table === 'workspace_getting_started') return { data: [] }
    if (table === 'workspace_onboarding') return { data: null }
    return undefined
}

function request(body: unknown, authorization: string | null = `Bearer ${BOX_KEY}`) {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (authorization) headers.authorization = authorization
    return new Request('https://rerun.test/api/webhooks/engine', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
}

function notification(overrides: Record<string, unknown> = {}) {
    return { event: 'agent.notification', kind: 'info', agentId: 'engine-own', sessionId: 'engine-session', runId: 'run-1', message: 'Done with the report', timestamp: '2026-09-30T10:00:00.000Z', ...overrides }
}

describe('POST /api/webhooks/engine', () => {
    let db: FakeSupabase

    beforeEach(() => {
        vi.clearAllMocks()
        // The workspace an engine key names is kept for a moment: each test starts without it.
        forgetMachine(WORKSPACE_ID)
        session = null
        participants = []
        prefsOf = Object.fromEntries(MEMBERS.map(id => [id, { version: 2, email: true }]))
        memberPrefsOf = {}
        memberPrefsReadFails = false
        incidentOpens = true
        resolvedUsers = []
        sentToday = 1
        authUser = {}
        blockedDomain = false
        db = fakeSupabase(resolve)
        Object.assign(db.client, { auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@acme.io`, ...authUser } } }) } } })
        withServiceRole(db)
        vi.mocked(sendNotificationEmail).mockResolvedValue({ ok: true, id: 'email-1' })
    })

    it.each([
        ['no authorization header', null],
        ['an empty bearer', 'Bearer '],
        ['a non bearer scheme', `Basic ${BOX_KEY}`],
    ])('answers 401 with %s and reads nothing', async (_label, authorization) => {
        const response = await POST(request(notification(), authorization))

        expect(response.status).toBe(401)
        expect(db.calls).toHaveLength(0)
    })

    it('answers 400 on a body that is not JSON', async () => {
        const response = await POST(request('{not json'))

        expect(response.status).toBe(400)
    })

    it('answers 400 on a payload that is neither a getting-started event nor a notification', async () => {
        const response = await POST(request(notification({ message: '' })))

        expect(response.status).toBe(400)
        expect(db.chainsOn('notifications')).toHaveLength(0)
    })

    describe('getting-started events', () => {
        it('answers 401 for a token that names no machine and records nothing', async () => {
            const response = await POST(request({ event: 'agent.schedule.created' }, 'Bearer forged-key'))

            expect(response.status).toBe(401)
            expect(eqValue(db.chainsOn('engine_pool')[0], 'engine_api_key')).toBe('forged-key')
            expect(db.writes('workspace_getting_started')).toHaveLength(0)
        })

        it('makes the member who asked for a schedule in a chat follow its coworker', async () => {
            const response = await POST(request({ event: 'agent.schedule.created', agentId: 'engine-own', metadata: { scheduleSlug: 'weekly', authorId: 'user-2' } }))

            expect(response.status).toBe(202)
            expect(db.writes('workspace_members')).toEqual([expect.objectContaining({ payload: { notification_prefs: expect.objectContaining({ coworkers: { 'agent-own': { mode: 'default', follow: true } } }) } })])
            expect(db.writes('users')).toEqual([])
        })

        it('never overrides a member who stopped following, nor follows for someone outside the workspace', async () => {
            prefsOf = { 'user-2': { version: 2, coworkers: { 'agent-own': { mode: 'default', follow: false } } } }
            await POST(request({ event: 'agent.trigger.created', agentId: 'engine-own', metadata: { triggerSlug: 'lead', authorId: 'user-2' } }))
            await POST(request({ event: 'agent.trigger.created', agentId: 'engine-own', metadata: { triggerSlug: 'lead', authorId: 'stranger' } }))

            expect(db.writes('workspace_members')).toEqual([])
            expect(db.writes('users')).toEqual([])
        })

        it('records the step on the workspace the token names', async () => {
            const response = await POST(request({ event: 'box.connection.connected' }))

            expect(response.status).toBe(202)
            const [written, reported] = db.writes('workspace_getting_started')
            expect(written).toEqual(expect.objectContaining({ method: 'upsert', payload: [{ workspace_id: WORKSPACE_ID, item: 'ai_provider' }] }))
            expect(reported).toEqual(expect.objectContaining({ method: 'update', payload: { reported_at: expect.any(String) } }))
        })
    })

    describe('a Vault entry signed out', () => {
        it('takes it without storing a notification: the entry itself says it', async () => {
            const response = await POST(request({ event: 'box.vault.signed_out', kind: 'connector', agentId: null, message: 'Linear', metadata: { itemId: 'item-1' } }))

            expect(response.status).toBe(202)
            expect(db.writes('notifications')).toEqual([])
        })

        it('tells the admins once the machine has its answer', async () => {
            await POST(request({ event: 'box.vault.signed_out', kind: 'connector', agentId: null, message: 'Linear', metadata: { itemId: 'item-1' } }))
            await afterResponse()

            expect(alertLostVaultEntry).toHaveBeenCalledWith(WORKSPACE_ID, 'item-1')
        })
    })

    describe('notifications', () => {
        it('answers 401 for a token that names no machine and stores nothing', async () => {
            const response = await POST(request(notification(), 'Bearer forged-key'))

            expect(response.status).toBe(401)
            expect(db.chainsOn('agents')).toHaveLength(0)
            expect(db.writes('notifications')).toHaveLength(0)
        })

        it('looks the agent up inside the workspace the token names', async () => {
            const response = await POST(request(notification()))

            expect(response.status).toBe(202)
            const [lookup] = db.chainsOn('agents')
            expect(eqValue(lookup, 'workspace_id')).toBe(WORKSPACE_ID)
            expect(eqValue(lookup, 'engine_agent_id')).toBe('engine-own')
            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ workspace_id: WORKSPACE_ID, agent_id: 'agent-own', space_id: 'space-1' }) })])
        })

        it('never attaches an agent of another workspace to the notification', async () => {
            const response = await POST(request(notification({ agentId: 'engine-foreign' })))

            expect(response.status).toBe(202)
            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ workspace_id: WORKSPACE_ID, agent_id: null, space_id: null }) })])
        })

        it('never mirrors a session for an agent of another workspace', async () => {
            const response = await POST(request(notification({ event: 'agent.session.created', agentId: 'engine-foreign' })))

            expect(response.status).toBe(202)
            expect(ensureSessionRow).not.toHaveBeenCalled()
        })

        it('resolves the originating agent inside the same workspace only', async () => {
            const response = await POST(request(notification({ event: 'agent.session.created', originAgentId: 'engine-foreign', source: 'delegate' })))

            expect(response.status).toBe(202)
            const originLookup = db.chainsOn('agents')[1]
            expect(eqValue(originLookup, 'workspace_id')).toBe(WORKSPACE_ID)
            expect(ensureSessionRow).toHaveBeenCalledWith('agent-own', 'engine-session', 'Scheduled run', expect.objectContaining({ originAgentId: null }))
        })

        // RER-704: the Chief of Staff calls a coworker for a member who does not follow it.
        it('makes the member behind a call a participant of the conversation it opens', async () => {
            vi.mocked(ensureSessionRow).mockResolvedValueOnce('session-row-1')

            await POST(request(notification({ event: 'agent.session.created', source: 'agent', metadata: { authorId: 'user-1' } })))

            expect(db.writes('session_participants')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ session_id: 'session-row-1', user_id: 'user-1' }) })])
        })

        it('makes nobody outside the workspace a participant of a conversation a call opens', async () => {
            vi.mocked(ensureSessionRow).mockResolvedValueOnce('session-row-1')

            await POST(request(notification({ event: 'agent.session.created', source: 'agent', metadata: { authorId: 'stranger' } })))

            expect(db.writes('session_participants')).toEqual([])
        })

        it('routes the approval of a called coworker to the member behind the call', async () => {
            vi.mocked(ensureSessionRow).mockResolvedValueOnce('session-row-1')
            await POST(request(notification({ event: 'agent.session.created', source: 'agent', metadata: { authorId: 'user-1' } })))
            session = { id: 'session-row-1', source: 'agent' }
            participants = db.writes('session_participants').map(write => (write.payload as { user_id: string }).user_id)

            await POST(request(notification({ kind: 'approval', message: 'Wants to use #thinkcentre', metadata: { toolName: 'request_computer_access' } })))

            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ source: 'agent', recipients: { 'user-1': 'mine' } }) })])
        })

        it.each(['done', 'error'])('leaves the end (%s) of a called run to whoever follows the coworker, not the member behind the call', async kind => {
            session = { id: 'session-row-1', source: 'agent' }
            participants = ['user-1']
            prefsOf['user-2'] = { version: 2, email: true, coworkers: { 'agent-own': { mode: 'default', follow: true } } }

            await POST(request(notification({ event: 'agent.message.completed', kind, message: 'Message completed', metadata: { source: 'chat', status: kind } })))

            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ recipients: { 'user-2': 'followed' } }) })])
        })

        it('gives the member the end of the run their answer started in a called conversation', async () => {
            session = { id: 'session-row-1', source: 'agent' }
            participants = ['user-1']

            await POST(request(notification({ event: 'agent.message.completed', kind: 'done', message: 'Message completed', metadata: { source: 'chat', status: 'done', authorId: 'user-1' } })))

            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ recipients: { 'user-1': 'mine' } }) })])
        })

        // A workspace of several members used to credit every run to its owner.
        it('credits a finished chat run to the member who sent the message', async () => {
            vi.mocked(resolveWorkspaceMemberEmail).mockResolvedValueOnce('member@rerun.test')

            await POST(request(notification({ event: 'agent.message.completed', kind: 'done', metadata: { authorId: 'user-2' } })))

            expect(resolveWorkspaceMemberEmail).toHaveBeenCalledWith(WORKSPACE_ID, 'user-2')
            expect(captureServer).toHaveBeenCalledWith('member@rerun.test', 'agent_run_completed', expect.any(Object), expect.any(Object))
        })

        it('falls back to the owner when the engine names no author', async () => {
            vi.mocked(resolveWorkspaceOwner).mockResolvedValueOnce({ userId: 'user-1', email: 'owner@rerun.test' })

            await POST(request(notification({ event: 'agent.message.completed', kind: 'done', metadata: {} })))

            expect(resolveWorkspaceMemberEmail).not.toHaveBeenCalled()
            expect(captureServer).toHaveBeenCalledWith('owner@rerun.test', 'agent_run_completed', expect.any(Object), expect.any(Object))
        })

        it('routes a question to the member waiting on it, not to the whole workspace', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'question' })))

            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ source: 'dashboard', recipients: { 'user-2': 'mine' } }) })])
        })

        it('hands a scheduled task nobody follows to the owner, who keeps it', async () => {
            session = { id: 'session-1', source: 'schedule' }
            vi.mocked(resolveWorkspaceOwner).mockResolvedValue({ userId: 'user-1', email: 'owner@rerun.test' })

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'error', source: 'schedule', metadata: { scheduleSlug: 'weekly' } })))

            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ recipients: { 'user-1': 'followed' } }) })])
            expect(db.writes('workspace_members')).toEqual([expect.objectContaining({ payload: { notification_prefs: expect.objectContaining({ coworkers: { 'agent-own': { mode: 'default', follow: true } } }) } })])
        })

        // A failed read must neither send the account's settings in place of this workspace's, nor write them over its settings there.
        it('keeps the notification and writes no settings when the members\' settings cannot be read', async () => {
            session = { id: 'session-1', source: 'schedule' }
            vi.mocked(resolveWorkspaceOwner).mockResolvedValue({ userId: 'user-1', email: 'owner@rerun.test' })
            memberPrefsReadFails = true

            const response = await POST(request(notification({ event: 'agent.schedule.completed', kind: 'error', source: 'schedule', metadata: { scheduleSlug: 'weekly' } })))

            expect(response.status).toBe(202)
            expect(db.writes('notifications')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ recipients: {} }) })])
            expect(db.writes('workspace_members')).toEqual([])
            expect(db.writes('users')).toEqual([])
        })

        it('emails a member who is away once per incident, saying why', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'question' })))
            incidentOpens = false
            await POST(request(notification({ kind: 'question' })))

            expect(sendNotificationEmail).toHaveBeenCalledTimes(1)
            expect(sendNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'user-2@acme.io', kind: 'question', reason: 'You started this run.' }))
            expect(db.chainsOn('rpc:open_notification_incident')[0][0].args[1]).toEqual({ p_user_id: 'user-2', p_source_key: 'engine-own:session:engine-session' })
        })

        it('drops the incident when its email never left, so the next failure can try again', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']
            vi.mocked(sendNotificationEmail).mockResolvedValue({ ok: false, error: 'boom' })

            await POST(request(notification({ kind: 'question' })))

            const dropped = db.chainsOn('notification_incidents').filter(chain => writeMethodOf(chain) === 'delete')
            expect(dropped).toHaveLength(1)
            expect(eqValue(dropped[0], 'user_id')).toBe('user-2')
            expect(eqValue(dropped[0], 'source_key')).toBe('engine-own:session:engine-session')
        })

        it('keeps the incident open once its email left', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'question' })))

            expect(sendNotificationEmail).toHaveBeenCalledTimes(1)
            expect(db.chainsOn('notification_incidents')).toHaveLength(0)
        })

        it('emails nobody who has the app open', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']
            vi.mocked(loadPresence).mockResolvedValueOnce([{ user_id: 'user-2', last_seen_at: new Date().toISOString() }])

            await POST(request(notification({ kind: 'question' })))

            expect(sendNotificationEmail).not.toHaveBeenCalled()
            expect(db.chainsOn('rpc:open_notification_incident')).toHaveLength(0)
        })

        it('titles a finished scheduled run after what it did and keeps the routine name', async () => {
            session = { id: 'session-1', source: 'schedule', title: 'Daily missions apply', automation_name: 'Daily missions apply' }
            vi.mocked(generateRunTitle).mockResolvedValue({ title: '4 applications sent: Doctolib, Qonto', nothingToReport: false })

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'done', source: 'schedule', metadata: { scheduleSlug: 'daily', finalText: 'I sent 4 applications…' } })))
            await afterResponse()

            expect(generateRunTitle).toHaveBeenCalledWith('Daily missions apply', 'I sent 4 applications…', false)
            const update = db.writes('sessions').find(write => write.payload && 'outcome' in (write.payload as object))
            expect(update?.payload).toEqual({ automation_name: 'Daily missions apply', outcome: 'done', title: '4 applications sent: Doctolib, Qonto' })
        })

        it('marks a run that found nothing and one that failed', async () => {
            session = { id: 'session-1', source: 'schedule', title: 'Daily missions apply', automation_name: 'Daily missions apply' }
            vi.mocked(generateRunTitle).mockResolvedValueOnce({ title: 'No new mission', nothingToReport: true }).mockResolvedValueOnce(null)

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'done', source: 'schedule', metadata: { scheduleSlug: 'daily', finalText: 'Nothing new today' } })))
            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'error', source: 'schedule', metadata: { scheduleSlug: 'daily', error: 'LinkedIn session expired' } })))
            await afterResponse()

            const outcomes = db.writes('sessions').filter(write => write.payload && 'outcome' in (write.payload as object)).map(write => write.payload)
            expect(outcomes).toEqual([
                { automation_name: 'Daily missions apply', outcome: 'nothing', title: 'No new mission' },
                { automation_name: 'Daily missions apply', outcome: 'failed' },
            ])
        })

        it('keeps the name someone gave the run, and still records how it ended', async () => {
            session = { id: 'session-1', source: 'schedule', title: 'Monday applications', automation_name: 'Daily missions apply' }
            vi.mocked(generateRunTitle).mockResolvedValue({ title: '4 applications sent: Doctolib, Qonto', nothingToReport: false })

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'done', source: 'schedule', metadata: { scheduleSlug: 'daily', finalText: 'I sent 4 applications…' } })))
            await afterResponse()

            const update = db.writes('sessions').find(write => write.payload && 'outcome' in (write.payload as object))
            expect(update?.payload).toEqual({ automation_name: 'Daily missions apply', outcome: 'done' })
        })

        it('leaves the title of a run from an engine that sent no answer', async () => {
            session = { id: 'session-1', source: 'schedule', title: 'Daily missions apply', automation_name: null }

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'done', source: 'schedule', metadata: { scheduleSlug: 'daily' } })))
            await afterResponse()

            expect(generateRunTitle).not.toHaveBeenCalled()
            expect(db.writes('sessions').map(write => write.payload)).toContainEqual({ automation_name: 'Daily missions apply', outcome: 'done' })
        })

        it('closes the incidents of a schedule that works again, and emails nobody about it', async () => {
            session = { id: 'session-1', source: 'schedule' }
            resolvedUsers = ['user-1']

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'done', source: 'schedule', metadata: { scheduleSlug: 'weekly' } })))

            expect(db.chainsOn('rpc:resolve_notification_incidents').map(chain => chain[0].args[1])).toEqual([{ p_source_key: 'engine-own:schedule:weekly' }, { p_source_key: 'engine-own:session:engine-session' }])
            expect(sendNotificationEmail).not.toHaveBeenCalled()
        })

        // RER-939: the settings chosen in another workspace used to decide for this one.
        it('follows the settings the member chose in this workspace, not the account’s', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']
            prefsOf['user-2'] = { version: 2, email: true, scope: 'everything' }
            memberPrefsOf['user-2'] = { version: 2, email: true, scope: 'nothing' }

            await POST(request(notification({ kind: 'question' })))

            expect(db.writes('notifications')).toHaveLength(1)
            expect(sendNotificationEmail).not.toHaveBeenCalled()
        })

        it('emails nobody who did not turn Email on', async () => {
            prefsOf = { 'user-1': null, 'user-2': { version: 2, scope: 'mine' } }
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'question' })))

            expect(db.writes('notifications')).toHaveLength(1)
            expect(sendNotificationEmail).not.toHaveBeenCalled()
            expect(db.chainsOn('rpc:open_notification_incident')).toHaveLength(0)
        })

        it('stops at three emails a day for one person, and leaves the incident open to another day', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']
            sentToday = 4

            await POST(request(notification({ kind: 'question' })))

            expect(sendNotificationEmail).not.toHaveBeenCalled()
            expect(db.writes('notification_email_dispatches').map(write => write.method)).toEqual(['insert', 'delete'])
            expect(db.chainsOn('notification_incidents').filter(chain => writeMethodOf(chain) === 'delete')).toHaveLength(1)
        })

        it('sends the third email of the day', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']
            sentToday = 3

            await POST(request(notification({ kind: 'question' })))

            expect(sendNotificationEmail).toHaveBeenCalledTimes(1)
            expect(db.writes('notification_email_dispatches')).toEqual([expect.objectContaining({ method: 'insert', payload: expect.objectContaining({ user_id: 'user-2', status: 'sent', kind: 'question' }) })])
        })

        it.each([
            ['an anonymous visitor', { is_anonymous: true }],
            ['a banned account', { banned_until: '2999-01-01T00:00:00Z' }],
            ['an address that can receive nothing', { email: 'someone@example.com' }],
        ])('never writes to %s', async (_who, user) => {
            authUser = user
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'question' })))

            expect(sendNotificationEmail).not.toHaveBeenCalled()
        })

        it('never writes to an address on a domain blocked for abuse', async () => {
            blockedDomain = true
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'question' })))

            expect(sendNotificationEmail).not.toHaveBeenCalled()
        })

        it('keeps a proposed skill out of the mailbox: it holds no run', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'approval', metadata: { toolName: 'skill_propose' } })))

            expect(sendNotificationEmail).not.toHaveBeenCalled()
        })

        it('names the app a coworker waits for, and says why in its own words', async () => {
            session = { id: 'session-1', source: 'dashboard' }
            participants = ['user-2']

            await POST(request(notification({ kind: 'connector', message: 'Set up gmail', metadata: { toolName: 'suggest_service', input: { services: [{ slug: 'gmail', reason: 'I need Gmail to sort the support inbox.' }] } } })))

            expect(sendNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ app: 'Gmail', message: 'I need Gmail to sort the support inbox.' }))
        })

        it('tells a broken run in the words of the inbox', async () => {
            session = { id: 'session-1', source: 'schedule' }
            prefsOf['user-2'] = { version: 2, email: true, coworkers: { 'agent-own': { mode: 'default', follow: true } } }

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'error', source: 'schedule', message: 'Schedule "weekly" failed: boom', metadata: { scheduleSlug: 'weekly', error: 'The Google Sheets token expired.' } })))

            expect(sendNotificationEmail).toHaveBeenCalledTimes(1)
            expect(sendNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', message: 'The Google Sheets token expired.' }))
        })

        it('leaves a run its account turned away to the alert of the account', async () => {
            session = { id: 'session-1', source: 'schedule' }
            prefsOf['user-2'] = { version: 2, email: true, coworkers: { 'agent-own': { mode: 'default', follow: true } } }

            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'error', source: 'schedule', metadata: { scheduleSlug: 'weekly', errorCode: 'provider_unauthorized', provider: 'claude', error: '401' } })))
            await afterResponse()

            expect(sendNotificationEmail).not.toHaveBeenCalled()
            expect(alertSignedOutAccounts).toHaveBeenCalledWith(WORKSPACE_ID, 'claude')
        })

        it('alerts about no account for a run that broke on something else', async () => {
            await POST(request(notification({ event: 'agent.schedule.completed', kind: 'error', source: 'schedule', metadata: { scheduleSlug: 'weekly', errorCode: 'provider_overloaded' } })))
            await afterResponse()

            expect(alertSignedOutAccounts).not.toHaveBeenCalled()
        })

        it('closes the alert of the account a run went through on', async () => {
            await POST(request(notification({ event: 'agent.message.completed', kind: 'done', metadata: { provider: 'claude' } })))
            await afterResponse()

            expect(closeReconnectedAccounts).toHaveBeenCalledWith(WORKSPACE_ID, 'claude')
        })

        it.each([
            ['on the Rerun credit', { event: 'agent.message.completed', kind: 'done', metadata: { provider: 'rerun' } }],
            ['that names no provider', { event: 'agent.message.completed', kind: 'done' }],
            ['that was stopped', { event: 'agent.message.completed', kind: 'done', metadata: { provider: 'claude', status: 'cancelled' } }],
            ['that broke', { event: 'agent.message.completed', kind: 'error', metadata: { provider: 'claude' } }],
            ['that asks a question', { kind: 'question', metadata: { provider: 'claude' } }],
        ])('closes no alert for a run %s', async (_, overrides) => {
            await POST(request(notification(overrides)))
            await afterResponse()

            expect(closeReconnectedAccounts).not.toHaveBeenCalled()
        })

        it('closes the alerts of the accounts that work again once one is connected', async () => {
            await POST(request({ event: 'box.connection.connected', kind: 'info', agentId: null, message: 'claude', timestamp: '2026-11-24T10:00:00.000Z' }))
            await afterResponse()

            expect(closeReconnectedAccounts).toHaveBeenCalledWith(WORKSPACE_ID)
        })

        it('releases the conversations the refused account stopped once it is connected again, for its provider', async () => {
            await POST(request({ event: 'box.connection.connected', kind: 'info', agentId: null, message: 'claude', timestamp: '2026-11-24T10:00:00.000Z' }))
            await afterResponse()

            expect(releaseSignedOutSessions).toHaveBeenCalledWith(WORKSPACE_ID, 'claude')
        })

        it('stores a heads-up of the Chief of Staff for the member whose thread it ran in, and pushes it under its name', async () => {
            session = { id: 'thread-1', source: 'dashboard', owner_user_id: 'user-2' }

            const response = await POST(request(notification({ agentId: FOREMAN_AGENT_ID, message: 'Your weekly digest is ready' })))

            expect(response.status).toBe(202)
            const insert = db.chainsOn('notifications').flat().find(call => call.method === 'insert')
            expect(insert?.args[0]).toMatchObject({ workspace_id: WORKSPACE_ID, agent_id: 'agent-cos', space_id: null, engine_agent_id: FOREMAN_AGENT_ID, engine_session_id: 'engine-session', kind: 'info', recipients: { 'user-2': 'mine' } })
            expect(pushNotification).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ agentId: FOREMAN_AGENT_ID, agentName: 'Chief of Staff', conversationId: 'thread-1', recipients: { 'user-2': 'mine' } }))
        })

        it('tells only the member who holds the thread that the Chief of Staff is waiting on them, with buttons', async () => {
            session = { id: 'thread-1', source: 'dashboard', owner_user_id: 'user-2' }
            participants = ['user-1']

            await POST(request(notification({ agentId: FOREMAN_AGENT_ID, kind: 'question', metadata: { toolName: 'ask_user', toolCallId: 'call-1' } })))

            const insert = db.chainsOn('notifications').flat().find(call => call.method === 'insert')
            expect(insert?.args[0]).toMatchObject({ agent_id: 'agent-cos', kind: 'question', recipients: { 'user-2': 'mine' } })
            expect(pushNotification).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ agentId: FOREMAN_AGENT_ID, conversationId: 'thread-1', recipients: { 'user-2': 'mine' } }))
        })

        it('tells nobody about a run of the Chief of Staff whose thread the hub does not know', async () => {
            session = null

            await POST(request(notification({ agentId: FOREMAN_AGENT_ID, kind: 'error' })))

            const insert = db.chainsOn('notifications').flat().find(call => call.method === 'insert')
            expect(insert?.args[0]).toMatchObject({ agent_id: 'agent-cos', recipients: {} })
            expect(sendNotificationEmail).not.toHaveBeenCalled()
        })

        it('marks the thread of a finished run of the Chief of Staff, and never counts it as a run of the team', async () => {
            session = { id: 'thread-1', source: 'dashboard', owner_user_id: 'user-2' }

            const response = await POST(request(notification({ agentId: FOREMAN_AGENT_ID, event: 'agent.message.completed', kind: 'done', metadata: { authorId: 'user-2' } })))

            expect(response.status).toBe(202)
            const update = db.writes('sessions').find(write => write.method === 'update')
            expect(update?.payload).toEqual({ status: 'idle', limit_resumes_at: null })
            expect(captureServer).not.toHaveBeenCalled()
        })
    })

    describe('a run paused on its plan', () => {
        const paused = { event: 'agent.message.completed', kind: 'error', message: 'Message failed: You have hit your usage limit', metadata: { status: 'paused', errorCode: 'provider_usage_limit', resumesAt: '2026-12-04T16:40:00.000Z', provider: 'codex' } }

        it('leaves the conversation idle until the hour it carries on at, and tells nobody of a failure', async () => {

            const response = await POST(request(notification(paused)))
            await afterResponse()

            expect(response.status).toBe(202)
            expect(db.writes('sessions').find(write => write.method === 'update')?.payload).toEqual({ status: 'idle', limit_resumes_at: '2026-12-04T16:40:00.000Z' })
            expect(db.chainsOn('notifications').flat().find(call => call.method === 'insert')).toBeUndefined()
            expect(sendNotificationEmail).not.toHaveBeenCalled()
            expect(captureServer).not.toHaveBeenCalled()
        })

        it('works again once a run of the conversation starts, and only on a paused conversation', async () => {
            const response = await POST(request({ event: 'agent.run.started', kind: 'info', agentId: 'engine-own', sessionId: 'engine-session', runId: 'run-2', message: 'schedule', source: 'chat', timestamp: '2026-12-04T16:40:30.000Z' }))

            expect(response.status).toBe(202)
            const lift = db.chainsOn('sessions').find(chain => chain.some(call => call.method === 'update'))
            expect(lift?.find(call => call.method === 'update')?.args[0]).toEqual({ status: 'working', limit_resumes_at: null })
            expect(lift).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'eq', args: ['agent_id', 'agent-own'] }), expect.objectContaining({ method: 'eq', args: ['engine_session_id', 'engine-session'] }), expect.objectContaining({ method: 'not', args: ['limit_resumes_at', 'is', null] })]))
        })
    })
})
