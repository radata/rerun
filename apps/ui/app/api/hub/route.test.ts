import { FOREMAN_AGENT_ID, FOREMAN_HUB_TOKEN_HEADER } from '@rerun/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readRerunCredit } from '@/app/api/_services/ai-status-hub.service'
import { dispatchBoardHubTool } from '@/app/api/_services/board-hub.service'
import { dispatchCreateAgentHubTool } from '@/app/api/_services/create-agent-hub.service'
import { dispatchAccountTool } from '@/app/api/_services/mcp-account.service'
import { dispatchHubTool } from '@/app/api/_services/hub-dispatch.service'
import { dispatchTeamHubTool } from '@/app/api/_services/team-hub.service'
import { authenticateEngineToken } from '@/app/api/_services/workspace-engine.service'
import { mintForemanHubToken } from '@/lib/foreman/hub-token'
import { dispatchInboxTool } from '@/lib/foreman/inbox-tools'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

import { POST } from './route'

vi.mock('@/app/api/_services/workspace-engine.service', () => ({ authenticateEngineToken: vi.fn() }))
vi.mock('@/app/api/_services/hub-dispatch.service', () => ({ dispatchHubTool: vi.fn() }))
vi.mock('@/app/api/_services/team-hub.service', async () => ({ dispatchTeamHubTool: vi.fn(), isTeamHubTool: (name: string) => name.startsWith('team_') }))
vi.mock('@/app/api/_services/ai-status-hub.service', () => ({ readRerunCredit: vi.fn(), isAiStatusHubTool: (name: string) => name === 'rerun_credit' }))
vi.mock('@/app/api/_services/mcp-account.service', () => ({ dispatchAccountTool: vi.fn() }))
vi.mock('@/app/api/_services/create-agent-hub.service', () => ({ dispatchCreateAgentHubTool: vi.fn(), isCreateAgentHubTool: (name: string) => name === 'create_agent' || name === 'list_spaces' }))
vi.mock('@/app/api/_services/board-hub.service', () => ({ dispatchBoardHubTool: vi.fn(), isBoardHubTool: (name: string) => name.startsWith('board_') }))
vi.mock('@/app/api/_auth/ownership', () => ({ workspaceFounderUserId: vi.fn().mockResolvedValue('founder') }))
vi.mock('@/lib/foreman/onboarding-tools', () => ({ dispatchWorkspaceOnboardingTool: vi.fn() }))
vi.mock('@/lib/foreman/search-docs', () => ({ searchDocs: vi.fn() }))
vi.mock('@/lib/foreman/box-tools', () => ({ dispatchBoxTool: vi.fn() }))
vi.mock('@/lib/foreman/inbox-tools', () => ({ dispatchInboxTool: vi.fn() }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn().mockReturnValue({}) }))
vi.mock('@/supabase/supabase-helpers', () => ({ selectMaybeSingle: vi.fn() }))
vi.mock('@/lib/brand/workspace', async () => ({ workspaceBrand: vi.fn(async () => (await import('@rerun/contracts')).RERUN_BRAND) }))

const WORKSPACE_ID = 7

function hubRequest({ token = 'engine-key', agent, foremanToken, body = { tool: 'list_agents', args: {} } }: { token?: string | null; agent?: string; foremanToken?: string | null; body?: unknown } = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token !== null) headers.authorization = `Bearer ${token}`
    if (agent !== undefined) headers['x-rerun-agent'] = agent
    if (foremanToken) headers[FOREMAN_HUB_TOKEN_HEADER] = foremanToken
    return new Request('https://rerun.test/api/hub', { method: 'POST', headers, body: JSON.stringify(body) })
}

describe('POST /api/hub', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.stubEnv('FOREMAN_HUB_TOKEN_SECRET', 'test-secret')
        vi.stubEnv('FOREMAN_HUB_TOKEN_REQUIRED', '0')
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.mocked(authenticateEngineToken).mockImplementation(async token => (token === 'engine-key' ? { workspaceId: WORKSPACE_ID } : null))
        vi.mocked(dispatchAccountTool).mockResolvedValue({ agents: [] })
        vi.mocked(dispatchHubTool).mockResolvedValue({ ok: true } as never)
    })

    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('refuses a request without an engine key', async () => {
        const response = await POST(hubRequest({ token: null, agent: 'engine-agent' }))

        expect(response.status).toBe(401)
        expect(authenticateEngineToken).toHaveBeenCalledWith('')
        expect(dispatchHubTool).not.toHaveBeenCalled()
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('refuses a request carrying a key that names no engine', async () => {
        const response = await POST(hubRequest({ token: 'stolen-key', agent: FOREMAN_AGENT_ID }))

        expect(response.status).toBe(401)
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    // A loop in a coworker's run: held back before it loads the hub, and told to wait.
    it('holds back a coworker past its calls of the minute, and leaves the others of its workspace alone', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { id: 'agent-row' }, error: null } as never)
        const call = (agent: string) => POST(hubRequest({ agent, body: { tool: 'service_search', args: {} } })).then(response => response.json())
        for (let made = 0; made < 600; made += 1) await call('looping')
        vi.mocked(dispatchHubTool).mockClear()

        await expect(call('looping')).resolves.toEqual({ error: expect.stringContaining('Too many calls in a minute') })
        expect(dispatchHubTool).not.toHaveBeenCalled()
        await expect(call('quiet')).resolves.toEqual({ ok: true })
    })

    it('asks for the calling agent before running anything', async () => {
        const response = await POST(hubRequest())

        expect(response.status).toBe(400)
        expect(selectMaybeSingle).not.toHaveBeenCalled()
        expect(dispatchHubTool).not.toHaveBeenCalled()
    })

    it('refuses an agent that belongs to another workspace', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: null, error: null })

        const response = await POST(hubRequest({ agent: 'engine-agent-of-someone-else' }))

        expect(response.status).toBe(403)
        expect(vi.mocked(selectMaybeSingle).mock.calls[0][1]).toBe('agents')
        expect(vi.mocked(selectMaybeSingle).mock.calls[0][3]).toEqual({ engine_agent_id: 'engine-agent-of-someone-else', workspace_id: WORKSPACE_ID })
        expect(dispatchHubTool).not.toHaveBeenCalled()
    })

    it('runs a hub tool as the agent the engine key workspace owns', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { id: 'agent-1' }, error: null })

        const response = await POST(hubRequest({ agent: 'engine-agent', body: { tool: 'search_services', args: { query: 'gmail' } } }))

        expect(response.status).toBe(200)
        expect(dispatchHubTool).toHaveBeenCalledWith('agent-1', 'search_services', { query: 'gmail' }, WORKSPACE_ID, { kind: 'workspace', workspaceId: WORKSPACE_ID })
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('routes a coworker reading its team to the read-only team dispatch', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { id: 'agent-1' }, error: null })
        vi.mocked(dispatchTeamHubTool).mockResolvedValue({ agents: [] })

        const response = await POST(hubRequest({ agent: 'engine-agent', body: { tool: 'team_status', args: {} } }))

        expect(response.status).toBe(200)
        expect(dispatchTeamHubTool).toHaveBeenCalledWith('agent-1', WORKSPACE_ID, 'team_status', {}, { kind: 'workspace', workspaceId: WORKSPACE_ID })
        expect(dispatchHubTool).not.toHaveBeenCalled()
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('routes a coworker creating a coworker to the dispatch that checks its switch', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { id: 'agent-1' }, error: null })
        vi.mocked(dispatchCreateAgentHubTool).mockResolvedValue({ agentId: 'new-1' })
        const args = { name: 'Analyst', spaceId: 'box-2' }

        const response = await POST(hubRequest({ agent: 'engine-agent', body: { tool: 'create_agent', args } }))

        expect(await response.json()).toEqual({ agentId: 'new-1' })
        expect(dispatchCreateAgentHubTool).toHaveBeenCalledWith('agent-1', WORKSPACE_ID, 'create_agent', args)
        expect(dispatchHubTool).not.toHaveBeenCalled()
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('keeps the foreman creating coworkers on its own belt', async () => {
        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: mintForemanHubToken(WORKSPACE_ID), body: { tool: 'create_agent', args: { name: 'Analyst' } } }))

        expect(response.status).toBe(200)
        expect(dispatchCreateAgentHubTool).not.toHaveBeenCalled()
    })

    it('lets a coworker move only itself on the board', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { id: 'agent-1' }, error: null })
        vi.mocked(dispatchBoardHubTool).mockResolvedValue({ box: 'Sales', position: { col: 2, row: 0 } })
        const args = { col: 2, row: 0 }

        const response = await POST(hubRequest({ agent: 'engine-agent', body: { tool: 'board_move', args } }))

        expect(await response.json()).toEqual({ box: 'Sales', position: { col: 2, row: 0 } })
        expect(dispatchBoardHubTool).toHaveBeenCalledWith('agent-1', WORKSPACE_ID, 'board_move', args)
        expect(dispatchHubTool).not.toHaveBeenCalled()
    })

    it('never hands the board tools to the foreman, which has no cell', async () => {
        await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: mintForemanHubToken(WORKSPACE_ID), body: { tool: 'board_move', args: { box: 'Sales' } } }))

        expect(dispatchBoardHubTool).not.toHaveBeenCalled()
    })

    it('answers a coworker asking for the Rerun credit of the workspace its engine key names', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { id: 'agent-1' }, error: null })
        vi.mocked(readRerunCredit).mockResolvedValue({ credit: null })

        const response = await POST(hubRequest({ agent: 'engine-agent', body: { tool: 'rerun_credit', args: {} } }))

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ credit: null })
        expect(readRerunCredit).toHaveBeenCalledWith(WORKSPACE_ID)
        expect(dispatchHubTool).not.toHaveBeenCalled()
    })

    it('routes the foreman to its own belt, scoped to the workspace of the engine key', async () => {
        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: mintForemanHubToken(WORKSPACE_ID), body: { tool: 'list_agents', args: { spaceId: 'box-1' } } }))

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ agents: [] })
        expect(selectMaybeSingle).not.toHaveBeenCalled()
        expect(dispatchHubTool).not.toHaveBeenCalled()
        expect(dispatchAccountTool).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: WORKSPACE_ID }, 'list_agents', { spaceId: 'box-1' }, { actorUserId: null })
    })

    it('refuses a foreman tool that is not on its belt', async () => {
        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: mintForemanHubToken(WORKSPACE_ID), body: { tool: 'create_template', args: {} } }))

        expect(await response.json()).toEqual({ error: 'Unknown foreman tool: create_template' })
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('refuses a caller holding the engine key that impersonates the Foreman via x-rerun-agent to reach account tools', async () => {
        vi.stubEnv('FOREMAN_HUB_TOKEN_REQUIRED', '')

        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, body: { tool: 'list_agents', args: {} } }))

        expect(response.status).toBe(403)
        expect(await response.text()).toBe('Missing foreman token')
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('refuses a rewritten foreman token or one of another workspace, even while tolerant', async () => {
        const [payload, signature] = mintForemanHubToken(WORKSPACE_ID)!.split('.')
        const forged = `${Buffer.from(JSON.stringify({ ws: WORKSPACE_ID, exp: Date.now() + 1e12 })).toString('base64url')}.${signature}`

        for (const foremanToken of [mintForemanHubToken(99), forged, `${payload}.not-the-signature`]) {
            const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken }))
            expect(response.status).toBe(403)
            expect(await response.text()).toBe('Invalid foreman token')
        }
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('lets a foreman call without a token through while tolerant, and logs it', async () => {
        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, body: { tool: 'list_agents', args: {} } }))

        expect(response.status).toBe(200)
        expect(dispatchAccountTool).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: WORKSPACE_ID }, 'list_agents', {}, { actorUserId: null })
        expect(console.warn).toHaveBeenCalledWith('[hub] foreman call without token (tolerated)', { workspaceId: WORKSPACE_ID })
    })

    it('runs the foreman holding a valid token once the token is required', async () => {
        vi.stubEnv('FOREMAN_HUB_TOKEN_REQUIRED', '')

        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: mintForemanHubToken(WORKSPACE_ID), body: { tool: 'list_agents', args: {} } }))

        expect(response.status).toBe(200)
        expect(dispatchAccountTool).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: WORKSPACE_ID }, 'list_agents', {}, { actorUserId: null })
    })

    // Its own coworker tools reach a routine or a webhook run, which carries no token, as the
    // workspace: nothing else does once the token is required.
    it('runs the foreman’s own coworker tools without a token, as the workspace, and nothing else', async () => {
        vi.stubEnv('FOREMAN_HUB_TOKEN_REQUIRED', '')
        vi.mocked(dispatchTeamHubTool).mockResolvedValue({ agents: [] })

        const install = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, body: { tool: 'service_install', args: { slug: 'gmail' } } }))
        expect(install.status).toBe(200)
        expect(dispatchHubTool).toHaveBeenCalledWith(FOREMAN_AGENT_ID, 'service_install', { slug: 'gmail' }, WORKSPACE_ID, { kind: 'workspace', workspaceId: WORKSPACE_ID })

        const team = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, body: { tool: 'team_status', args: {} } }))
        expect(team.status).toBe(200)
        expect(dispatchTeamHubTool).toHaveBeenCalledWith(FOREMAN_AGENT_ID, WORKSPACE_ID, 'team_status', {}, { kind: 'workspace', workspaceId: WORKSPACE_ID })

        vi.clearAllMocks()
        for (const tool of ['list_agents', 'delete_agent']) {
            const refused = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, body: { tool, args: {} } }))
            expect(refused.status).toBe(403)
        }
        expect(dispatchHubTool).not.toHaveBeenCalled()
        expect(dispatchTeamHubTool).not.toHaveBeenCalled()
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('runs the foreman’s own coworker tools with the access of the member its token names', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { role: 'member', box_scope: 'assigned' }, error: null })
        vi.mocked(dispatchTeamHubTool).mockResolvedValue({ runs: [] })
        const token = mintForemanHubToken(WORKSPACE_ID, 'user-7')
        const member = { kind: 'user', userId: 'user-7', workspaceId: WORKSPACE_ID, role: 'member', boxScope: 'assigned' }

        expect((await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: token, body: { tool: 'service_install', args: { slug: 'gmail' } } }))).status).toBe(200)
        expect(dispatchHubTool).toHaveBeenCalledWith(FOREMAN_AGENT_ID, 'service_install', { slug: 'gmail' }, WORKSPACE_ID, member)

        expect((await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: token, body: { tool: 'team_list_runs', args: { agentId: 'a1' } } }))).status).toBe(200)
        expect(dispatchTeamHubTool).toHaveBeenCalledWith(FOREMAN_AGENT_ID, WORKSPACE_ID, 'team_list_runs', { agentId: 'a1' }, member)
    })

    it('runs a member’s foreman turn with that member’s access, not the workspace’s', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { role: 'member', box_scope: 'assigned' }, error: null })

        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: mintForemanHubToken(WORKSPACE_ID, 'user-7'), body: { tool: 'list_agents', args: {} } }))

        expect(response.status).toBe(200)
        expect(vi.mocked(selectMaybeSingle).mock.calls[0][1]).toBe('workspace_members')
        expect(vi.mocked(selectMaybeSingle).mock.calls[0][3]).toEqual({ user_id: 'user-7', workspace_id: WORKSPACE_ID })
        expect(dispatchAccountTool).toHaveBeenCalledWith({ kind: 'user', userId: 'user-7', workspaceId: WORKSPACE_ID, role: 'member', boxScope: 'assigned' }, 'list_agents', {}, { actorUserId: 'user-7' })
    })

    it('refuses the foreman of a member who has left the workspace since the turn started', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: null, error: null })

        const response = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: mintForemanHubToken(WORKSPACE_ID, 'user-gone'), body: { tool: 'list_agents', args: {} } }))

        expect(response.status).toBe(403)
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })
    it('lets a check-in read the workspace and refuses every tool that writes, with a 403', async () => {
        const token = mintForemanHubToken(WORKSPACE_ID, null, Date.now(), 'read')

        const read = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: token, body: { tool: 'list_agents', args: {} } }))
        expect(read.status).toBe(200)
        expect(dispatchAccountTool).toHaveBeenCalledTimes(1)

        for (const tool of ['create_agent', 'delete_agent', 'send_message', 'run_schedule_now', 'upsert_schedule', 'coworker_db_execute', 'set_name', 'create_boxes', 'install_template', 'answer_card']) {
            const write = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: token, body: { tool, args: {} } }))
            expect(write.status).toBe(403)
        }
        expect(dispatchAccountTool).toHaveBeenCalledTimes(1)
        expect(dispatchInboxTool).not.toHaveBeenCalled()
    })

    it('lets a check-in read what waits on the user, without answering it', async () => {
        vi.mocked(dispatchInboxTool).mockResolvedValue({ cards: [] })
        const token = mintForemanHubToken(WORKSPACE_ID, null, Date.now(), 'read')

        const read = await POST(hubRequest({ agent: FOREMAN_AGENT_ID, foremanToken: token, body: { tool: 'list_pending_cards', args: {} } }))

        expect(read.status).toBe(200)
        expect(dispatchInboxTool).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: WORKSPACE_ID }, 'list_pending_cards', {})
    })
})
