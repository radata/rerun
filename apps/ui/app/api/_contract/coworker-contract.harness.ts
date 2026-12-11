import { agentDetailSchema, connectionsListSchema } from '@rerun/contracts'
import { vi } from 'vitest'
import { z } from 'zod'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import type { Database } from '@/app/api/database.types'
import type { ServiceRegistry } from '@/lib/services/registry'
import { contractContext } from '@/test/mobile-contract'
import { fakeSupabase, tableResolver, type FakeSupabase, type SupabaseResolver } from '@/test/supabase-fake'

type Tables = Database['public']['Tables']
export type Rows<T extends keyof Tables> = Partial<Tables[T]['Row']>[]
type Engine = typeof import('@/lib/engine/client')

// One coworker as the app opens it: its sheet, its model, its keys, its files, its apps, its
// routines, its conversations and its screen. The services and actions run for real on a fake
// database; the engine of the workspace's machine is replaced at its HTTP client, and what lies past
// the hub (the AI calls of the kickoff, the relay of Rerun Cloud's hosts) is pinned.
const state = vi.hoisted(() => ({ db: null as FakeSupabase | null, ctx: null as WorkspaceContext | null, rows: {} as Record<string, object[]> }))

const engine = vi.hoisted(() => ({
    getAgent: vi.fn<Engine['getAgent']>(),
    createAgent: vi.fn<Engine['createAgent']>(),
    deleteAgent: vi.fn<Engine['deleteAgent']>(),
    patchAgent: vi.fn<Engine['patchAgent']>(),
    getAgentKeys: vi.fn<Engine['getAgentKeys']>(),
    updateAgentKeys: vi.fn<Engine['updateAgentKeys']>(),
    listConnections: vi.fn<Engine['listConnections']>(),
    listSessions: vi.fn<Engine['listSessions']>(),
    listFiles: vi.fn<Engine['listFiles']>(),
    readFileText: vi.fn<Engine['readFileText']>(),
    supportsVault: vi.fn<Engine['supportsVault']>(),
    listSchedules: vi.fn<Engine['listSchedules']>(),
    listTriggers: vi.fn<Engine['listTriggers']>(),
    updateSchedule: vi.fn<Engine['updateSchedule']>(),
    updateTrigger: vi.fn<Engine['updateTrigger']>(),
    listSkillSummaries: vi.fn<Engine['listSkillSummaries']>(),
    cancelSubRun: vi.fn<Engine['cancelSubRun']>(),
    supportsDesktop: vi.fn<Engine['supportsDesktop']>(),
    startDesktop: vi.fn<Engine['startDesktop']>(),
    startTakeover: vi.fn<Engine['startTakeover']>(),
    finishTakeover: vi.fn<Engine['finishTakeover']>(),
    setBrainAgentBoxes: vi.fn<Engine['setBrainAgentBoxes']>(),
    chat: vi.fn<Engine['chat']>(),
}))

vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<Engine>()), ...engine }))
vi.mock('@/app/api/_auth/ownership', async importOriginal => (await import('@/test/mobile-contract')).ownershipMock(state, importOriginal, { admin: true }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => state.db?.client }))
vi.mock('@/supabase/server', async () => (await import('@/test/mobile-contract')).serverClientMock(state))
// The actions (desktop, sub-run) and the kickoff resolve their caller from the session, as the web does.
vi.mock('@/supabase/session/getServerSession', async importOriginal => (await import('@/test/mobile-contract')).workspaceSessionMock(state, importOriginal))
vi.mock('@rerun/cloud/billing', async importOriginal => ({
    ...(await importOriginal<typeof import('@rerun/cloud/billing')>()),
    activeAgentLimitFor: ((maxAgents: number | null) => maxAgents) satisfies typeof import('@rerun/cloud/billing').activeAgentLimitFor,
    rerunCreditTotalMicros: (await vi.importActual<typeof import('@/ee/lib/billing/plans')>('@/ee/lib/billing/plans')).rerunCreditTotalMicros,
}))
vi.mock('@rerun/cloud/engines', async importOriginal => ({
    ...(await importOriginal<typeof import('@rerun/cloud/engines')>()),
    DESKTOP_DIRECT: false,
    desktopRelayBase: (async () => 'wss://relay-01.rerun.build/box/3') satisfies typeof import('@rerun/cloud/engines').desktopRelayBase,
}))
vi.mock('@/lib/ai/reformulate-kickoff', () => ({
    reformulateKickoff: (async () => 'Find bakeries in Lyon that need a new website, and get yourself set up for it.') satisfies typeof import('@/lib/ai/reformulate-kickoff').reformulateKickoff,
}))
vi.mock('@/lib/ai/generate-title', () => ({ generateSessionTitle: (async () => 'Bakeries in Lyon') satisfies typeof import('@/lib/ai/generate-title').generateSessionTitle }))

export const SPACE = '3f2b8c1e-6a4d-4e9b-8f7a-2c5d1e9b0a47'
export const SCOUT = '8d4e2a1f-3b6c-4d7e-9a8b-1c2d3e4f5a6b'
export const LEDGER = 'b7c6d5e4-f3a2-4b1c-8d9e-0f1a2b3c4d5e'
export const STRANGER = 'e1d2c3b4-a5f6-4e7d-8c9b-0a1b2c3d4e5f'
const COS = 'd3c2b1a0-9f8e-4d7c-8b6a-5f4e3d2c1b0a'
export const GENERAL = 'c4a1e2b3-5d6f-4a7b-8c9d-0e1f2a3b4c5d'
export const THREAD = 'f6e5d4c3-b2a1-4f0e-9d8c-7b6a5f4e3d2c'
export const CREATED: Record<string, string> = { agents: '0a9b8c7d-6e5f-4a3b-8c1d-2e3f4a5b6c7d', sessions: '1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e' }

const agents: Rows<'agents'> = [
    { id: SCOUT, name: 'Scout', handle: 'scout', kind: 'coworker', description: 'Finds leads in Lyon', template_id: 'lead-finder', status: 'idle', col: 0, row: 0, workspace_id: 7, space_id: SPACE, engine_agent_id: 'scout', disabled_at: null, disabled_reason: null, created_at: '2026-11-03T10:00:00.000Z' },
    { id: LEDGER, name: 'Ledger', handle: 'ledger', kind: 'coworker', description: null, template_id: null, status: 'idle', col: 2, row: 0, workspace_id: 7, space_id: SPACE, engine_agent_id: 'ledger', disabled_at: '2026-11-15T10:00:00.000Z', disabled_reason: 'plan_limit', created_at: '2026-11-04T10:00:00.000Z' },
    { id: COS, name: 'Chief of Staff', handle: null, kind: 'foreman', description: null, template_id: null, status: 'idle', col: 0, row: 0, workspace_id: 7, space_id: null, engine_agent_id: 'foreman', disabled_at: null, disabled_reason: null, created_at: '2026-11-02T09:00:00.000Z' },
    { id: STRANGER, name: 'Scout', handle: 'scout', kind: 'coworker', description: null, template_id: null, status: 'idle', col: 0, row: 0, workspace_id: 9, space_id: '9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f', engine_agent_id: 'scout', disabled_at: null, disabled_reason: null, created_at: '2026-11-05T10:00:00.000Z' },
]
const spaces: Rows<'spaces'> = [{ id: SPACE, workspace_id: 7, name: 'Sales', visibility: 'workspace', col_start: 0, row_start: 0, col_end: 7, row_end: 7, created_at: '2026-11-02T09:00:00.000Z' }]
const sessions: Rows<'sessions'> = [
    { id: GENERAL, agent_id: SCOUT, engine_session_id: 'eng-general', title: 'General', status: 'idle', source: 'dashboard', kind: 'general', origin_agent_id: null, automation_name: null, outcome: null, first_message: null, created_at: '2026-11-03T10:05:00.000Z', updated_at: '2026-11-18T08:00:00.000Z', limit_resumes_at: '2026-11-18T11:00:00.000Z' },
    { id: THREAD, agent_id: SCOUT, engine_session_id: 'eng-thread', title: 'Bakeries in Lyon', status: 'awaiting_question', source: 'dashboard', kind: 'thread', origin_agent_id: null, automation_name: null, outcome: null, first_message: 'Find bakeries in Lyon', created_at: '2026-11-18T09:00:00.000Z', updated_at: '2026-11-18T09:30:00.000Z' },
]
// One run of a named routine, and one of a routine its runs only name by their title.
export const routineRuns: Rows<'sessions'> = [
    { id: 'run-2', agent_id: SCOUT, engine_session_id: 'eng-run-2', title: 'Monday: 12 bakeries', status: 'idle', source: 'schedule', kind: 'thread', origin_agent_id: null, automation_name: 'Weekly leads', outcome: 'done', first_message: null, created_at: '2026-11-17T08:00:00.000Z', updated_at: '2026-11-17T08:05:00.000Z' },
    { id: 'run-1', agent_id: SCOUT, engine_session_id: 'eng-run-1', title: 'Daily digest', status: 'idle', source: 'trigger', kind: 'thread', origin_agent_id: null, automation_name: null, outcome: 'failed', first_message: null, created_at: '2026-11-16T08:00:00.000Z', updated_at: '2026-11-16T08:05:00.000Z' },
]
export const notifications: Rows<'notifications'> = [
    { id: '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f', workspace_id: 7, agent_id: SCOUT, engine_agent_id: 'scout', engine_session_id: 'eng-thread', event: 'agent.question', kind: 'question', message: 'Should I include the bakeries of Villeurbanne?', metadata: null, recipients: null, created_at: '2026-11-18T09:30:00.000Z' },
]
const unseenRuns: Database['public']['Functions']['unseen_runs']['Returns'] = [
    { agent_id: SCOUT, session_id: GENERAL, last_at: '2026-11-18T08:00:00.000Z', message: 'Your weekly list is ready.', run_count: 1, slug: 'weekly-leads', source: 'schedule', title: 'Weekly leads', automation_name: null },
]

export const workspace = (maxAgents: number): Rows<'workspaces'>[number] => ({ id: 7, name: 'Atelier Nord', max_agents: maxAgents, subscription_status: 'active', locale: 'en' })

function database(): FakeSupabase {
    state.rows = {
        agents: agents.map(row => ({ ...row })),
        spaces,
        sessions: sessions.map(row => ({ ...row })),
        notifications,
        space_members: [],
        users: [{ id: 'user-ada', locale: null }] satisfies Rows<'users'>,
        workspace_members: [{ workspace_id: 7, user_id: 'user-ada', role: 'admin', pinned_models: [{ connectionId: 'rerun', model: 'rerun-fast' }, { connectionId: 'cnx-gone', model: 'gpt-5' }] }] satisfies Rows<'workspace_members'>,
        services: [{ slug: 'hubspot', name: 'HubSpot', icon: 'https://cdn.rerun.build/services/hubspot.svg', category: 'crm', enabled: true }] satisfies Rows<'services'>,
        engine_pool: [{ id: 'pool-1', engine_host: 'box-001.rerun.internal', engine_api_key: 'box-key', provider_server_id: 'srv-1', host_id: 'host-01', box_index: 3, claimed_by_workspace_id: 7 }] satisfies Rows<'engine_pool'>,
        workspaces: [workspace(10)],
        'rpc:unseen_runs': unseenRuns,
        // Each coworker's latest conversation and the last thing said in it, as the database function reads them.
        'rpc:coworker_previews': [
            { agent_id: SCOUT, session_id: THREAD, title: 'Bakeries in Lyon', status: 'awaiting_question', updated_at: '2026-11-18T09:30:00.000Z', last_message: 'Should I include the bakeries of Villeurbanne?', last_message_from: 'agent', last_message_at: '2026-11-18T09:30:00.000Z', last_message_author_id: null },
            { agent_id: LEDGER, session_id: null, title: null, status: null, updated_at: null, last_message: null, last_message_from: null, last_message_at: null, last_message_author_id: null },
        ],
    }
    const read = tableResolver(state.rows)
    // An inserted coworker or conversation is there for the next read, with the id the database gives it.
    const resolve: SupabaseResolver = (table, calls) => {
        const insert = calls.find(call => call.method === 'insert')
        if (insert && CREATED[table]) {
            const row = { id: CREATED[table], created_at: new Date().toISOString(), ...(insert.args[0] as object) }
            state.rows[table].push(row)
            return { data: row }
        }
        return read(table, calls)
    }
    return fakeSupabase(resolve)
}

export const scoutDetail = agentDetailSchema.parse({
    id: 'scout',
    config: { name: 'scout', displayName: 'Scout', description: 'Finds leads in Lyon', connectionId: 'cnx-oc', provider: 'opencode', model: 'go/glm-5.3' },
    soul: '# Scout\nYou find the bakeries and restaurants of Lyon that need a new website.',
    resolvedConnectionId: 'cnx-oc',
    resolvedProvider: 'opencode',
    resolvedModel: 'go/glm-5.3',
} satisfies z.input<typeof agentDetailSchema>)

export const connections = connectionsListSchema.parse({
    connections: [
        { id: 'rerun', name: 'Rerun', provider: 'rerun', models: ['rerun-fast', 'rerun-max'], createdAt: '2026-11-02T09:00:00.000Z', connected: true },
        { id: 'cnx-oc', name: 'OpenCode Go', provider: 'opencode', models: ['go/deepseek-v4-pro', 'go/glm-5.3'], createdAt: '2026-11-10T14:00:00.000Z', connected: true },
    ],
    default: { connectionId: 'cnx-oc', model: 'go/deepseek-v4-pro' },
} satisfies z.input<typeof connectionsListSchema>)

const engineSessions: Awaited<ReturnType<Engine['listSessions']>> = [
    { id: 'eng-general', agentId: 'scout', title: 'General', status: 'open', source: 'dashboard', originAgentId: null, originSessionId: null, createdAt: '2026-11-03T10:05:00.000Z', updatedAt: '2026-11-18T08:00:00.000Z' },
    { id: 'eng-thread', agentId: 'scout', title: 'Bakeries in Lyon', status: 'open', source: 'dashboard', originAgentId: null, originSessionId: null, createdAt: '2026-11-18T09:00:00.000Z', updatedAt: '2026-11-18T09:30:00.000Z' },
    { id: 'eng-from-ledger', agentId: 'scout', title: 'Unpaid invoices of October', status: 'open', source: 'agent', originAgentId: 'ledger', originSessionId: 'eng-ledger-1', createdAt: '2026-11-17T16:00:00.000Z', updatedAt: '2026-11-17T16:10:00.000Z' },
]

const registry: ServiceRegistry = {
    services: {
        hubspot: { status: 'active', config: {}, authMethodId: 'oauth', mcpServers: ['hubspot'], envKeys: [], skills: [], oauth: { serverName: 'hubspot', url: 'https://mcp.hubspot.com/mcp' }, installedAt: '2026-11-06T11:00:00.000Z' },
    },
}

const schedules: Awaited<ReturnType<Engine['listSchedules']>> = [
    { slug: 'weekly-leads', name: 'Weekly leads', description: '', enabled: true, cron: '0 9 * * 1', runAt: null, timezone: 'Europe/Paris', lastRunAt: '2026-11-17T08:00:00.000Z', connectionId: null, provider: null, model: null, effort: null, kind: 'instruction', script: null, body: 'List 20 new bakeries in Lyon.', createdAt: '2026-11-06T11:00:00.000Z' },
]
const triggers: Awaited<ReturnType<Engine['listTriggers']>> = [
    { slug: 'new-lead', name: 'New lead', description: '', enabled: false, token: 'tok_9f8e7d', methods: ['POST'], lastFiredAt: null, fireCount: 0, connectionId: null, provider: null, model: null, effort: null, verification: null, unreadableVerification: false, deliveryHeader: null, conversationKey: null, body: 'Qualify the lead in the payload.', createdAt: '2026-11-07T11:00:00.000Z' },
]

const filesByFolder: Record<string, Awaited<ReturnType<Engine['listFiles']>>> = {
    '.': [
        { name: 'report.pdf', type: 'file', size: 48_213, modifiedAt: '2026-11-17T18:00:00.000Z' },
        { name: 'leads', type: 'dir', size: 0 },
        { name: '.rerun', type: 'dir', size: 0 },
        { name: 'node_modules', type: 'dir', size: 0 },
    ],
    leads: [
        { name: 'lyon.csv', type: 'file', size: 1_204, modifiedAt: '2026-11-18T09:20:00.000Z' },
        { name: 'storefront.jpg', type: 'file', size: 310_552, modifiedAt: '2026-11-16T12:00:00.000Z' },
    ],
}

export const OLD_IOS = 'ios/1.3.2 (35)'
export const CURRENT_IOS = 'ios/1.4.0 (40)'

export function resetCoworkerContract() {
    for (const fn of Object.values(engine)) fn.mockReset()
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        throw new Error(`No request leaves a contract test: ${String(input)}`)
    })
    vi.stubEnv('MOBILE_IOS_OPENCODE_BUILD', '40')
    engine.getAgent.mockResolvedValue(scoutDetail)
    engine.createAgent.mockImplementation(async (_conn, params) => agentDetailSchema.parse({ id: params.config.name, config: { name: params.config.name, displayName: params.config.displayName }, soul: '' }))
    engine.deleteAgent.mockResolvedValue()
    engine.setBrainAgentBoxes.mockResolvedValue()
    engine.patchAgent.mockResolvedValue(scoutDetail)
    engine.listConnections.mockResolvedValue(connections)
    engine.listSessions.mockResolvedValue(engineSessions)
    engine.listFiles.mockImplementation(async (_conn, _base, folder) => filesByFolder[folder] ?? [])
    engine.readFileText.mockResolvedValue({ path: '.rerun/services.json', content: JSON.stringify(registry) })
    engine.supportsVault.mockResolvedValue(false)
    engine.listSchedules.mockResolvedValue(schedules)
    engine.listTriggers.mockResolvedValue(triggers)
    engine.supportsDesktop.mockResolvedValue(true)
    engine.startDesktop.mockResolvedValue({ available: true, screens: [{ agentId: 'scout', viewers: 0, takeover: false, dock: true, agentDriving: false }] })
    engine.chat.mockResolvedValue(new Response('', { headers: { 'x-session-id': 'eng-kickoff', 'x-run-id': 'run_01JDKICK' } }))
    const db = database()
    state.db = db
    state.ctx = contractContext(db)
}

export function restoreCoworkerContract() {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
}

export { engine, state }
