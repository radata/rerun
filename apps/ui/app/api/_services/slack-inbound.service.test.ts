import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureSessionRow } from '@/app/api/_services/chat.service'
import { claimQuota, markNeedsReconnect } from '@/lib/apps/connections'
import { slackApi } from '@/lib/apps/slack/client'
import { sealAppSecrets } from '@/lib/apps/slack/connections'
import { startChat } from '@/lib/chat/start-chat'
import { fakeSupabase, keeps, writeMethodOf } from '@/test/supabase-fake'
import { memberActor } from '@/app/api/_auth/access'
import { replyAs } from '@/app/api/_services/reply.service'
import { ApiError } from '@/lib/api-error'
import { encodeCardAction } from '@/lib/apps/slack/cards'
import { workspaceBrand } from '@/lib/brand/workspace'
import { handleSlackEvent, handleSlackInteraction, type SlackConnection } from './slack-inbound.service'

vi.mock('@/app/api/_services/chat.service', () => ({ ensureSessionRow: vi.fn(async () => 'row-new') }))
vi.mock('@/app/api/_services/notification-audience.service', () => ({ recordSessionParticipant: vi.fn() }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn(async () => ({ baseUrl: 'http://engine', apiKey: 'k' })) }))
vi.mock('@/lib/apps/analytics', () => ({ reportWorkspaceEvent: vi.fn() }))
vi.mock('@/lib/apps/connections', () => ({ claimQuota: vi.fn(async () => true), connectionScope: (id: string) => `connection:${id}`, markNeedsReconnect: vi.fn() }))
vi.mock('@/lib/apps/slack/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/apps/slack/client')>()), slackApi: vi.fn() }))
vi.mock('@/app/api/_services/session-history.service', () => ({ NOT_ARCHIVED: { archived_at: { isNull: true } } }))
vi.mock('@/lib/chat/start-chat', () => ({
    QUEUED_RETRY_DELAYS_MS: [],
    startChat: vi.fn(),
    refusedAsArchived: async (res: Response) => res.status === 409 && ((await res.clone().json().catch(() => null)) as { code?: string } | null)?.code === 'archived',
}))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: vi.fn(async () => ({ name: 'Rerun', appUrl: 'https://app.rerun.test' })) }))
vi.mock('@/app/api/_services/reply.service', () => ({ replyAs: vi.fn(async () => ({ runId: 'run-2' })) }))
vi.mock('@/app/api/_auth/access', () => ({ memberActor: vi.fn(async (workspaceId: number, userId: string) => ({ kind: 'user', userId, workspaceId, role: 'admin', boxScope: 'all' })) }))

beforeAll(() => {
    vi.stubEnv('TWO_STEP_SEAL_KEY', 'slack-inbound-test-key')
})

type Row = Record<string, unknown>
let tables: Record<string, Row[]>

function database() {
    const fake = fakeSupabase((table, calls) => {
        const rows = tables[table] ?? []
        const filters = calls.filter(call => !['from', 'select', 'update', 'order', 'limit', 'maybeSingle', 'single'].includes(call.method))
        const matching = rows.filter(row => filters.every(call => keeps(row, call)))
        if (writeMethodOf(calls) === 'update') {
            for (const row of matching) Object.assign(row, calls.find(call => call.method === 'update')!.args[0] as Row)
            return { data: matching }
        }
        if (calls.some(call => call.method === 'maybeSingle')) return { data: matching[0] ?? null }
        return { data: matching }
    })
    Object.assign(fake.client, { auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: id === 'user-paul' ? 'Paul@Acme.test' : 'other@acme.test' } } }) } } })
    return fake.client
}

function connection(overrides: Partial<SlackConnection> = {}): SlackConnection {
    return { id: 'c1', workspace_id: 7, label: 'Léa', status: 'connected', pause_reason: null, provider_account_id: 'A_LEA', provider_member_id: 'U_LEA', provider_credentials: sealAppSecrets({ clientId: '1', clientSecret: 's', botToken: 'xoxb-lea' }), ...overrides }
}

const calls = (method: string) => vi.mocked(slackApi).mock.calls.filter(call => call[0] === method).map(call => call[2] as Row)

beforeEach(() => {
    vi.clearAllMocks()
    tables = {
        app_connection_agents: [{ agent_id: 'agent-1', connection_id: 'c1' }],
        agents: [{ id: 'agent-1', workspace_id: 7, name: 'Léa', kind: 'coworker', space_id: 'box-1', engine_agent_id: 'eng-lea', disabled_at: null }],
        workspace_apps: [{ workspace_id: 7, app_slug: 'slack', status: 'active', provider_team_id: 'T1' }],
        workspace_members: [{ workspace_id: 7, user_id: 'user-paul', organization_staff: false }],
        sessions: [],
        app_connections: [{ id: 'c1' }],
    }
    vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { real_name: 'Paul Martin', tz: 'Europe/Paris', profile: { email: 'paul@acme.test' } } } : {}) as never)
    vi.mocked(startChat).mockResolvedValue(new Response('', { status: 200, headers: { 'x-session-id': 'eng-session-1', 'x-run-id': 'run-1' } }))
})

const mention = { team_id: 'T1', event_id: 'Ev1', event_time: 1765000000, event: { type: 'app_mention', user: 'U_PAUL', text: '<@U_LEA> prepare the call', channel: 'C1', channel_type: 'channel', ts: '1765000000.000100' } }

describe('handleSlackEvent', () => {
    it('starts a conversation on a mention, as the member who wrote, tied to its thread', async () => {
        await handleSlackEvent(database(), connection(), mention, new Date('2026-12-02T09:00:00Z'))

        expect(calls('reactions.add')[0]).toEqual({ channel: 'C1', timestamp: '1765000000.000100', name: 'eyes' })
        const [, engineAgentId, params] = vi.mocked(startChat).mock.calls[0]
        expect(engineAgentId).toBe('eng-lea')
        expect(params).toMatchObject({ sessionId: undefined, source: 'api', author: { id: 'user-paul', name: 'Paul Martin', timezone: 'Europe/Paris' }, callableAgentIds: ['eng-lea', 'foreman'] })
        expect(params.message).toContain('@Léa prepare the call')
        expect(params.message).toContain('sender="a member of this workspace"')
        expect(ensureSessionRow).toHaveBeenCalledWith('agent-1', 'eng-session-1', '@Léa prepare the call', { source: 'api', status: 'working' })
    })

    it('ties the new conversation to the thread it answers in', async () => {
        tables.sessions.push({ id: 'row-new', agent_id: 'agent-1' })
        await handleSlackEvent(database(), connection(), mention)
        expect(tables.sessions[0].channel).toBe('slack:T1:C1:1765000000.000100')
    })

    it('continues the conversation of a thread', async () => {
        tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', engine_session_id: 'eng-session-0', channel: 'slack:T1:C1:1765000000.000001' })
        const reply = { ...mention, event: { ...mention.event, type: 'message', text: 'and the numbers?', thread_ts: '1765000000.000001', ts: '1765000200.000001' } }
        await handleSlackEvent(database(), connection(), reply)
        expect(vi.mocked(startChat).mock.calls[0][2]).toMatchObject({ sessionId: 'eng-session-0' })
        expect(ensureSessionRow).not.toHaveBeenCalled()
    })

    it('hands the coworker the thread it is mentioned in, and none for a mention outside a thread or a DM', async () => {
        const sent = async (event: object) => {
            vi.mocked(startChat).mockClear()
            await handleSlackEvent(database(), connection(), { ...mention, event: { ...mention.event, ...event } })
            return vi.mocked(startChat).mock.calls[0][2].message
        }
        expect(await sent({ thread_ts: '1765000000.000001', ts: '1765000200.000001' })).toContain('channel="C1" thread_ts="1765000000.000001"')
        expect(await sent({})).not.toContain('thread_ts=')
        expect(await sent({ type: 'message', channel: 'D1', channel_type: 'im', thread_ts: '1765000000.000001', ts: '1765000300.000001' })).not.toContain('thread_ts=')
    })

    it('speaks to someone who is not a member without a Rerun author', async () => {
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { real_name: 'Karim', is_restricted: true, profile: { email: 'karim@client.test' } } } : {}) as never)
        await handleSlackEvent(database(), connection(), mention)
        const params = vi.mocked(startChat).mock.calls[0][2]
        expect(params.author).toBeUndefined()
        expect(params.message).toContain('sender="a guest of the Slack"')
    })

    it('says so in the thread while paused, without waking the coworker', async () => {
        await handleSlackEvent(database(), connection({ status: 'paused', pause_reason: 'slots' }), mention)
        expect(startChat).not.toHaveBeenCalled()
        expect(calls('chat.postMessage')[0]).toMatchObject({ channel: 'C1', thread_ts: '1765000000.000100', text: expect.stringContaining('slot') })
    })

    it('stays quiet while paused in a thread it only follows', async () => {
        tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', engine_session_id: 'eng-session-0', channel: 'slack:T1:C1:1765000000.000001' })
        const reply = { ...mention, event: { ...mention.event, type: 'message', text: 'lunch at noon?', thread_ts: '1765000000.000001', ts: '1765000200.000001' } }
        await handleSlackEvent(database(), connection({ status: 'paused', pause_reason: 'slots' }), reply)
        expect(startChat).not.toHaveBeenCalled()
        expect(calls('chat.postMessage')).toEqual([])
    })

    it('stops at the daily wake-up limit', async () => {
        vi.mocked(claimQuota).mockResolvedValueOnce(false)
        await handleSlackEvent(database(), connection(), mention)
        expect(startChat).not.toHaveBeenCalled()
        expect(calls('chat.postMessage')[0].text).toContain('limit')
    })

    it('tells a person the coworker is still busy in this conversation', async () => {
        vi.mocked(startChat).mockResolvedValue(new Response('', { status: 409 }))
        await handleSlackEvent(database(), connection(), mention)
        expect(calls('reactions.add').map(call => call.name)).toEqual(['eyes', 'hourglass_flowing_sand'])
        expect(calls('chat.postMessage')[0].text).toContain('still working')
        expect(ensureSessionRow).not.toHaveBeenCalled()
    })

    it('says a thread whose conversation was archived in Rerun is archived, without waking the coworker', async () => {
        tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', engine_session_id: 'eng-session-0', channel: 'slack:T1:C1:1765000000.000001', archived_at: '2026-12-01T10:00:00Z' })
        const again = { ...mention, event: { ...mention.event, thread_ts: '1765000000.000001', ts: '1765000200.000001' } }
        await handleSlackEvent(database(), connection(), again)
        expect(startChat).not.toHaveBeenCalled()
        expect(claimQuota).not.toHaveBeenCalled()
        expect(calls('reactions.add')).toEqual([])
        expect(calls('chat.postMessage')[0]).toMatchObject({ channel: 'C1', thread_ts: '1765000000.000001', text: expect.stringContaining('archived in Rerun') })
    })

    it('names the app an agency runs for its client, never Rerun', async () => {
        vi.mocked(workspaceBrand).mockResolvedValueOnce({ name: 'Nordlys', appUrl: 'https://nordlys.teamhq.test' } as never)
        tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', engine_session_id: 'eng-session-0', channel: 'slack:T1:C1:1765000000.000001', archived_at: '2026-12-01T10:00:00Z' })
        await handleSlackEvent(database(), connection(), { ...mention, event: { ...mention.event, thread_ts: '1765000000.000001', ts: '1765000200.000001' } })
        expect(calls('chat.postMessage')[0].text).toBe('This conversation was archived in Nordlys. Restore it there, or mention me in a new thread.')
    })

    it('stays quiet in an archived thread it only follows', async () => {
        tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', engine_session_id: 'eng-session-0', channel: 'slack:T1:C1:1765000000.000001', archived_at: '2026-12-01T10:00:00Z' })
        const reply = { ...mention, event: { ...mention.event, type: 'message', text: 'lunch at noon?', thread_ts: '1765000000.000001', ts: '1765000200.000001' } }
        await handleSlackEvent(database(), connection(), reply)
        expect(startChat).not.toHaveBeenCalled()
        expect(calls('chat.postMessage')).toEqual([])
    })

    it('starts a new conversation in a DM whose last one was archived', async () => {
        const now = new Date('2026-12-02T09:00:00Z')
        tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', engine_session_id: 'eng-session-0', channel: 'slack:T1:D1:1765000000.000001', updated_at: '2026-12-02T08:30:00Z', archived_at: '2026-12-02T08:40:00Z' })
        const dm = { ...mention, event: { ...mention.event, type: 'message', channel: 'D1', channel_type: 'im', text: 'one more thing' } }
        await handleSlackEvent(database(), connection(), dm, now)
        expect(vi.mocked(startChat).mock.calls[0][2]).toMatchObject({ sessionId: undefined })
        expect(ensureSessionRow).toHaveBeenCalled()
    })

    it('says a conversation the machine holds archived is archived, not that it is busy', async () => {
        vi.mocked(startChat).mockResolvedValue(Response.json({ code: 'archived' }, { status: 409 }))
        await handleSlackEvent(database(), connection(), mention)
        expect(calls('reactions.add').map(call => call.name)).toEqual(['eyes'])
        expect(calls('chat.postMessage')[0].text).toContain('archived in Rerun')
    })

    it('records the run it started, the only one whose end goes back to Slack', async () => {
        tables.sessions.push({ id: 'row-new', agent_id: 'agent-1' })
        await handleSlackEvent(database(), connection(), mention)
        expect(tables.sessions[0]).toMatchObject({ channel: 'slack:T1:C1:1765000000.000100', channel_run_id: 'run-1' })
    })

    it('says in the thread it could not start when the engine is out of reach', async () => {
        vi.mocked(startChat).mockRejectedValueOnce(new Error('fetch failed'))
        await handleSlackEvent(database(), connection(), mention)
        expect(calls('reactions.add').map(call => call.name)).toEqual(['eyes', 'x'])
        expect(calls('chat.postMessage')[0].text).toContain('could not start')
    })

    it('never takes someone of another company for a member, whatever their email', async () => {
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { team_id: 'T_OTHER', real_name: 'Paul Martin', profile: { email: 'paul@acme.test' } } } : {}) as never)
        await handleSlackEvent(database(), connection(), mention)
        const params = vi.mocked(startChat).mock.calls[0][2]
        expect(params.author).toBeUndefined()
        expect(params.message).toContain('someone outside the company')
    })

    it('reads who is from outside against the Slack the workspace connected, not the team of the event', async () => {
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { team_id: 'T_OTHER', real_name: 'Paul Martin', profile: { email: 'paul@acme.test' } } } : {}) as never)
        tables.sessions.push({ id: 'row-new', agent_id: 'agent-1' })
        await handleSlackEvent(database(), connection(), { ...mention, team_id: 'T_OTHER' })
        const params = vi.mocked(startChat).mock.calls[0][2]
        expect(params.author).toBeUndefined()
        expect(params.message).toContain('someone outside the company')
        expect(tables.sessions[0].channel).toBe('slack:T1:C1:1765000000.000100')
    })

    it('keeps a coworker paused for its slot paused when its app is uninstalled', async () => {
        await handleSlackEvent(database(), connection({ status: 'paused', pause_reason: 'slots' }), { team_id: 'T1', event_id: 'Ev4', event: { type: 'app_uninstalled' } })
        expect(markNeedsReconnect).not.toHaveBeenCalled()
    })

    it('signs the coworker out when Slack uninstalls its app', async () => {
        await handleSlackEvent(database(), connection(), { team_id: 'T1', event_id: 'Ev2', event: { type: 'app_uninstalled' } })
        expect(markNeedsReconnect).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'c1', label: 'Léa' }), 'slack', 'uninstalled')
    })

    it('draws its Home tab for whoever opens it', async () => {
        tables.agents[0].description = 'Sales assistant.'
        tables.sessions.push({ agent_id: 'agent-1', title: 'My brief', updated_at: '2026-12-02T08:00:00Z', channel: 'slack:T1:D_PAUL:1765000000.000100' }, { agent_id: 'agent-1', title: 'Someone else asked', updated_at: '2026-12-02T08:00:00Z', channel: 'slack:T1:D_KARIM:1765000000.000100' })
        vi.mocked(slackApi).mockImplementation(async method => (method === 'conversations.open' ? { channel: { id: 'D_PAUL' } } : {}) as never)
        await handleSlackEvent(database(), connection(), { team_id: 'T1', event_id: 'Ev3', event: { type: 'app_home_opened', user: 'U_PAUL', tab: 'home' } })
        const published = calls('views.publish')[0]
        expect(published.user_id).toBe('U_PAUL')
        expect(JSON.stringify(published.view)).toContain('Sales assistant.')
        expect(JSON.stringify(published.view)).toContain('My brief')
        expect(JSON.stringify(published.view)).not.toContain('Someone else asked')
        expect(startChat).not.toHaveBeenCalled()
    })

    it('ignores what is not meant for it', async () => {
        await handleSlackEvent(database(), connection(), { ...mention, event: { ...mention.event, type: 'message', text: 'lunch?' } })
        expect(startChat).not.toHaveBeenCalled()
        expect(slackApi).not.toHaveBeenCalled()
    })
})

describe('handleSlackInteraction', () => {
    const click = (kind: 'approval' | 'spend' | 'question', decision: 'approve' | 'deny' | 'answer', answer?: string, conversationId = 'row-1') => ({
        type: 'block_actions',
        user: { id: 'U_PAUL' },
        channel: { id: 'C1' },
        message: { ts: '1765000500.000100', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*I need an approval*' } }, { type: 'actions', elements: [] }] },
        actions: [{ value: encodeCardAction({ conversationId, toolCallId: 'call-1', kind, decision, answer }) }],
    })
    const withSession = () => tables.sessions.push({ id: 'row-1', agent_id: 'agent-1', channel: 'slack:T1:C1:1765000000.000100' })
    const clicking = () => ({ ...connection(), connected_by: 'user-admin' })

    it('answers as the member who clicked, and says so on the card', async () => {
        withSession()
        await handleSlackInteraction(database(), clicking(), click('approval', 'approve'))
        expect(memberActor).toHaveBeenCalledWith(7, 'user-paul')
        expect(tables.sessions[0].channel_run_id).toBe('run-2')
        expect(replyAs).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-paul' }), { id: 'user-paul', name: 'Paul Martin', timezone: 'Europe/Paris' }, 'row-1', { action: 'approve', toolCallId: 'call-1' })
        const update = calls('chat.update')[0]
        expect(update).toMatchObject({ channel: 'C1', ts: '1765000500.000100' })
        expect(JSON.stringify(update.blocks)).toContain('Approved by <@U_PAUL>')
    })

    it('lets someone who is not a member answer a question, through the admin who added the coworker', async () => {
        withSession()
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { real_name: 'Karim', profile: { email: 'karim@client.test' } } } : {}) as never)
        await handleSlackInteraction(database(), clicking(), click('question', 'answer', 'Hot leads'))
        expect(replyAs).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-admin' }), expect.objectContaining({ id: 'user-admin', name: 'Karim (Slack)' }), 'row-1', { action: 'reply', toolCallId: 'call-1', text: 'Hot leads' })
    })

    it('lets nobody of another company approve', async () => {
        withSession()
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { team_id: 'T_OTHER', real_name: 'Eve' } } : {}) as never)
        await handleSlackInteraction(database(), clicking(), click('approval', 'approve'))
        expect(replyAs).not.toHaveBeenCalled()
        expect(calls('chat.postEphemeral')[0].text).toContain('Only people of this Slack')
    })

    it('lets nobody Slack could not describe approve', async () => {
        withSession()
        vi.mocked(slackApi).mockImplementation(async method => {
            if (method === 'users.info') throw new Error('ratelimited')
            return {} as never
        })
        await handleSlackInteraction(database(), clicking(), click('approval', 'approve'))
        expect(replyAs).not.toHaveBeenCalled()
        expect(calls('chat.postEphemeral')[0].text).toContain('Only people of this Slack')
    })

    it('keeps a spend to the members of the workspace', async () => {
        withSession()
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { real_name: 'Karim', profile: { email: 'karim@client.test' } } } : {}) as never)
        await handleSlackInteraction(database(), clicking(), click('spend', 'approve'))
        expect(replyAs).not.toHaveBeenCalled()
        expect(calls('chat.postEphemeral')[0]).toMatchObject({ channel: 'C1', user: 'U_PAUL', text: expect.stringContaining('member') })
    })

    it('keeps a spend to the members of the workspace of an agency, by its name', async () => {
        withSession()
        vi.mocked(workspaceBrand).mockResolvedValueOnce({ name: 'Nordlys', appUrl: 'https://nordlys.teamhq.test' } as never)
        vi.mocked(slackApi).mockImplementation(async method => (method === 'users.info' ? { user: { real_name: 'Karim', profile: { email: 'karim@client.test' } } } : {}) as never)
        await handleSlackInteraction(database(), clicking(), click('spend', 'approve'))
        expect(calls('chat.postEphemeral')[0].text).toBe('Only a member of the Nordlys workspace can approve a spend. Ask one of them, or answer in Nordlys.')
    })

    it('says a card answered elsewhere was already answered', async () => {
        withSession()
        vi.mocked(replyAs).mockRejectedValueOnce(new ApiError(409, 'requestAlreadyAnswered'))
        await handleSlackInteraction(database(), clicking(), click('approval', 'deny'))
        expect(JSON.stringify(calls('chat.update')[0].blocks)).toContain('already')
    })

    it('says a card of an archived conversation is to be restored in Rerun', async () => {
        withSession()
        vi.mocked(replyAs).mockRejectedValueOnce(new ApiError(409, { error: 'This conversation is archived', code: 'conversationArchived' }))
        await handleSlackInteraction(database(), clicking(), click('approval', 'approve'))
        expect(calls('chat.update')).toEqual([])
        expect(calls('chat.postEphemeral')[0].text).toContain('archived in Rerun')
    })

    it('ignores a button that names a conversation of another thread', async () => {
        tables.sessions.push({ id: 'row-9', agent_id: 'agent-1', channel: 'slack:T1:C9:1765000000.000100' })
        await handleSlackInteraction(database(), clicking(), click('approval', 'approve', undefined, 'row-9'))
        expect(replyAs).not.toHaveBeenCalled()
    })
})
