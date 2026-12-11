import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryDatabase, type MemoryDatabase } from '@/ee/test/memory-database'
import { memberRow } from '@/ee/test/organization-world'
import { newRunAlert, RUN_ALERT_EVENT, type RunAlert } from '@/lib/notifications/run-alerts'

const state = vi.hoisted(() => ({ db: null as unknown, pending: [] as Promise<unknown>[], pushed: [] as { userIds: string[]; message: string }[], idsPerRead: [] as number[], emailed: [] as { to: string; sentence: string; unsubscribeUrl?: string }[] }))

vi.mock('next/server', () => ({ after: (task: () => unknown) => void state.pending.push(Promise.resolve().then(task)) }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => (state.db as MemoryDatabase).client }))
vi.mock('@rerun/cloud/email', () => ({
    pushNotification: async (_db: unknown, push: { recipients: Record<string, string>; notification: { message: string } }) => void state.pushed.push({ userIds: Object.keys(push.recipients), message: push.notification.message }),
    buildUnsubscribeUrl: () => 'https://app.rerun.build/unsubscribe',
}))
vi.mock('@rerun/analytics/server', () => ({ captureServer: async () => {}, deterministicUuid: () => 'uuid' }))
vi.mock('@/lib/ai/generate-run-title', () => ({ generateRunTitle: async () => null }))
vi.mock('@/lib/brand/workspace', async () => ({ workspaceBrand: async () => (await import('@rerun/contracts')).RERUN_BRAND }))
vi.mock('./workspace-engine.service', () => ({ authenticateEngineToken: async () => ({ workspaceId: WORKSPACE }) }))
vi.mock('./workspace-owner.service', () => ({ resolveWorkspaceMemberEmail: async () => null, resolveWorkspaceOwner: async () => null }))
vi.mock('./session-preview.service', () => ({ recordAgentReply: async () => {} }))
vi.mock('./ai-account-alert.service', () => ({ alertSignedOutAccounts: async () => {}, closeReconnectedAccounts: async () => {} }))
vi.mock('./chat.service', () => ({ ensureSessionRow: async () => 'session-1' }))
vi.mock('@/lib/webhooks/emit', () => ({ emitWebhookEvent: async () => {}, workspaceHasWebhooks: async () => false }))
vi.mock('./email.service', () => ({
    sendRunAlertEmail: async (email: { to: string; sentence: string; unsubscribeUrl?: string }) => {
        state.emailed.push({ to: email.to, sentence: email.sentence, unsubscribeUrl: email.unsubscribeUrl })
        return { ok: true, id: 'email-1' }
    },
}))

const WORKSPACE = 31
const WATCHER = '00000000-0000-4000-8000-0000000d0001'
const OTHER = '00000000-0000-4000-8000-0000000d0002'
const START = Date.UTC(2026, 11, 4, 9, 0, 0)

function world(alerts: RunAlert[], emails: Record<string, string> = {}) {
    const db = memoryDatabase(
        {
            workspace_members: [memberRow(WATCHER, WORKSPACE, { run_alerts: alerts }), memberRow(OTHER, WORKSPACE, { run_alerts: [] })],
            users: [
                { id: WATCHER, email_notification_prefs: { scope: 'nothing' } },
                { id: OTHER, email_notification_prefs: { scope: 'nothing' } },
            ],
            agents: [
                { id: 'agent-1', name: 'SEO Writer', workspace_id: WORKSPACE, space_id: null, kind: 'coworker', engine_agent_id: 'writer', disabled_at: null },
                { id: 'agent-2', name: 'Invoice Chaser', workspace_id: WORKSPACE, space_id: null, kind: 'coworker', engine_agent_id: 'chaser', disabled_at: null },
            ],
            workspaces: [{ id: WORKSPACE, name: 'Acme' }],
            sessions: [],
            session_participants: [],
            notifications: [],
            notification_incidents: [],
        },
        {
            emails,
            defaults: { notifications: () => ({ created_at: new Date().toISOString() }) },
            before: (table, calls) => {
                const sessionIds = calls.find(call => call.method === 'in' && call.args[0] === 'engine_session_id')
                if (table === 'notifications' && sessionIds) state.idsPerRead.push((sessionIds.args[1] as unknown[]).length)
                // The sweep asks for members whose list of alerts holds an enabled one on approvals. supabase-js
                // writes an array as a Postgres array, which PostgREST refuses on jsonb: only a JSON string goes through.
                const holds = calls.find(call => call.method === 'contains' && call.args[0] === 'run_alerts')
                if (table === 'workspace_members' && holds) {
                    if (typeof holds.args[1] !== 'string') return { data: null, error: { code: '22P02', message: 'invalid input syntax for type json' } }
                    const wanted = (JSON.parse(holds.args[1]) as Record<string, unknown>[])[0]
                    return { data: (state.db as MemoryDatabase).rows('workspace_members').filter(row => (row.run_alerts as Record<string, unknown>[]).some(alert => Object.entries(wanted).every(([key, value]) => alert[key] === value))) }
                }
                if (table !== 'rpc:resolve_notification_incidents') return
                const { p_source_key } = calls[0].args[1] as { p_source_key: string }
                for (const incident of (state.db as MemoryDatabase).rows('notification_incidents')) if (incident.source_key === p_source_key && !incident.resolved_at) incident.resolved_at = new Date().toISOString()
                return { data: null }
            },
        },
    )
    state.db = db
    return db
}

let minute = 0
const tick = () => vi.setSystemTime(START + ++minute * 60_000)

function routineEnd(failed: boolean, extra: Record<string, unknown> = {}) {
    tick()
    return {
        event: 'agent.schedule.completed',
        kind: failed ? 'error' : 'done',
        agentId: 'writer',
        sessionId: `engine-${minute}`,
        runId: `run-${minute}`,
        source: 'schedule',
        message: failed ? 'Schedule "Daily report" failed: timeout' : 'Schedule "Daily report" completed',
        timestamp: new Date().toISOString(),
        metadata: { source: 'schedule', status: failed ? 'error' : 'done', sourceName: 'Daily report', scheduleSlug: 'daily-report', ...(failed && { error: 'timeout' }), ...extra },
    }
}

function chatFailure(agentId: string) {
    tick()
    return { event: 'agent.message.completed', kind: 'error', agentId, sessionId: `chat-${minute}`, runId: `run-${minute}`, message: 'failed', timestamp: new Date().toISOString(), metadata: { status: 'error', error: 'boom' } }
}

const { recordNotification } = await import('./notification.service')
const { sweepWaitingRequests } = await import('./run-alert.service')
const { estimateRunAlert } = await import('./run-alert-settings.service')

async function record(payload: object) {
    await recordNotification('token', payload as never)
    while (state.pending.length) await Promise.all(state.pending.splice(0))
}

const fired = () => (state.db as MemoryDatabase).rows('notifications').filter(row => row.event === RUN_ALERT_EVENT)

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    minute = 0
    state.pending = []
    state.pushed = []
    state.idsPerRead = []
    state.emailed = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('an alert on a routine that keeps failing', () => {
    it('goes off on the second failure in a row, once, for the member who set it alone', async () => {
        world([newRunAlert('routine', { threshold: 2 })])
        await record(routineEnd(true))
        expect(fired()).toHaveLength(0)

        await record(routineEnd(true))
        expect(fired()).toHaveLength(1)
        expect(fired()[0]).toMatchObject({ kind: 'error', agent_id: 'agent-1', recipients: { [WATCHER]: 'workspace' }, message: 'Daily report failed 2 times in a row on SEO Writer.' })
        expect(fired()[0].metadata).toMatchObject({ alertKind: 'routine', conversation: { agentId: 'agent-1', engineSessionId: 'engine-2' } })
        expect(state.pushed).toContainEqual({ userIds: [WATCHER], message: 'Daily report failed 2 times in a row on SEO Writer.' })

        await record(routineEnd(true))
        expect(fired()).toHaveLength(1)
    })

    it('starts counting again after a run that works, a silent one of a script included', async () => {
        world([newRunAlert('routine', { threshold: 2 })])
        await record(routineEnd(true))
        await record(routineEnd(false, { script: true, quiet: true }))
        await record(routineEnd(true))
        expect(fired()).toHaveLength(0)

        await record(routineEnd(true))
        expect(fired()).toHaveLength(1)
    })

    it('emails the person when the alert asks for it, and counts the email in the daily cap', async () => {
        const db = world([newRunAlert('routine', { threshold: 1, email: true })], { [WATCHER]: 'jake@acme.com' })
        await record(routineEnd(true))
        expect(state.emailed).toEqual([{ to: 'jake@acme.com', sentence: 'Daily report failed on SEO Writer.', unsubscribeUrl: 'https://app.rerun.build/unsubscribe' }])
        expect(db.rows('notification_email_dispatches')).toMatchObject([{ user_id: WATCHER, workspace_id: WORKSPACE, kind: 'error', status: 'sent' }])
    })

    it('sends no email when the alert stays in the app', async () => {
        world([newRunAlert('routine', { threshold: 1 })], { [WATCHER]: 'jake@acme.com' })
        await record(routineEnd(true))
        expect(fired()).toHaveLength(1)
        expect(state.emailed).toEqual([])
    })

    it('stays quiet when it is turned off or follows another coworker', async () => {
        world([newRunAlert('routine', { threshold: 1, enabled: false }), newRunAlert('routine', { threshold: 1, agentIds: ['agent-2'] })])
        await record(routineEnd(true))
        expect(fired()).toHaveLength(0)
    })
})

describe('an alert on failed runs', () => {
    it('goes off when failed runs add up within the window, then stays quiet for that window', async () => {
        world([newRunAlert('failures', { threshold: 2, windowHours: 1 })])
        await record(chatFailure('writer'))
        expect(fired()).toHaveLength(0)
        await record(chatFailure('chaser'))
        expect(fired()).toHaveLength(1)
        expect(fired()[0]).toMatchObject({ agent_id: null, message: '2 runs failed in the last hour.' })
        await record(chatFailure('writer'))
        expect(fired()).toHaveLength(1)

        vi.setSystemTime(START + (minute += 90) * 60_000)
        await record(chatFailure('writer'))
        await record(chatFailure('writer'))
        expect(fired()).toHaveLength(2)
        expect(fired()[1].message).toBe('2 runs failed in the last hour, on SEO Writer.')
    })
})

describe('an alert on requests left waiting', () => {
    function waiting(db: MemoryDatabase, engineSessionId: string, kind: 'approval' | 'question', askedHoursAgo: number) {
        db.rows('sessions').push({ id: `session-${engineSessionId}`, agent_id: 'agent-1', engine_session_id: engineSessionId, status: kind === 'approval' ? 'awaiting_approval' : 'awaiting_question', archived_at: null })
        db.rows('notifications').push({ id: `ask-${engineSessionId}`, workspace_id: WORKSPACE, agent_id: 'agent-1', engine_session_id: engineSessionId, event: 'agent.notification', kind, created_at: new Date(Date.now() - askedHoursAgo * 3_600_000).toISOString() })
    }

    it('goes off once per request waiting past the threshold, all of them in one alert', async () => {
        tick()
        const db = world([newRunAlert('approvals', { threshold: 4 })])
        waiting(db, 'old-approval', 'approval', 5)
        waiting(db, 'old-question', 'question', 6)
        waiting(db, 'fresh', 'approval', 1)

        expect(await sweepWaitingRequests(db.client as never)).toEqual({ workspaces: 1, fired: 1 })
        expect(fired()).toHaveLength(1)
        expect(fired()[0]).toMatchObject({ kind: 'approval', recipients: { [WATCHER]: 'workspace' }, message: '2 requests have waited more than 4 hours, on SEO Writer.' })
        expect(fired()[0].metadata).toMatchObject({ requestIds: ['ask-old-approval', 'ask-old-question'], conversation: { agentId: 'agent-1', engineSessionId: 'old-question' } })

        expect(await sweepWaitingRequests(db.client as never)).toEqual({ workspaces: 1, fired: 0 })
        vi.setSystemTime(Date.now() + 4 * 3_600_000)
        await sweepWaitingRequests(db.client as never)
        expect(fired()).toHaveLength(2)
        expect(fired()[1].metadata).toMatchObject({ requestIds: ['ask-fresh'] })
    })

    it('reads hundreds of waiting conversations in batches the URL can carry', async () => {
        tick()
        const db = world([newRunAlert('approvals', { threshold: 4 })])
        for (let index = 0; index < 150; index++) waiting(db, `waiting-${index}`, 'approval', 5)

        expect(await sweepWaitingRequests(db.client as never)).toEqual({ workspaces: 1, fired: 1 })
        expect((fired()[0].metadata as { requestIds: string[] }).requestIds).toHaveLength(150)
        expect(state.idsPerRead).toEqual([100, 50])
    })

    it('leaves out the requests answered since', async () => {
        tick()
        const db = world([newRunAlert('approvals', { threshold: 1 })])
        waiting(db, 'answered', 'approval', 3)
        db.rows('sessions')[0].status = 'working'
        expect(await sweepWaitingRequests(db.client as never)).toEqual({ workspaces: 1, fired: 0 })
    })
})

describe('the estimate of an alert on a routine', () => {
    const owner = { workspaceId: WORKSPACE, userId: WATCHER, role: 'admin' as const, boxScope: 'all' }

    function routineRow(db: MemoryDatabase, slug: string, failed: boolean, extra: Record<string, unknown> = {}) {
        tick()
        db.rows('notifications').push({ id: `end-${minute}`, workspace_id: WORKSPACE, agent_id: 'agent-1', engine_session_id: null, event: 'agent.schedule.completed', kind: failed ? 'error' : 'done', metadata: { scheduleSlug: slug, ...extra }, created_at: new Date().toISOString() })
    }

    it('says nothing past one failure for a script whose successes may be silent', async () => {
        const db = world([])
        for (let run = 0; run < 3; run++) routineRow(db, 'nightly', true, { script: true })

        expect(await estimateRunAlert(db.client as never, owner, newRunAlert('routine', { threshold: 2 }))).toBeNull()
        expect(await estimateRunAlert(db.client as never, owner, newRunAlert('routine', { threshold: 1 }))).toBe(1)
        expect(await estimateRunAlert(db.client as never, owner, newRunAlert('routine', { threshold: 2, agentIds: ['agent-2'] }))).toBe(0)
    })

    it('counts a script that leaves its successes, and any routine that is not a script', async () => {
        const db = world([])
        routineRow(db, 'nightly', true, { script: true })
        routineRow(db, 'nightly', false, { script: true })
        routineRow(db, 'nightly', true, { script: true })
        routineRow(db, 'nightly', true, { script: true })
        routineRow(db, 'daily', true)
        routineRow(db, 'daily', true)

        expect(await estimateRunAlert(db.client as never, owner, newRunAlert('routine', { threshold: 2 }))).toBe(2)
    })
})
