import { workspaceActor } from '@/app/api/_auth/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemory, createTrigger, executeDb, getTrigger, listRuns, patchAgent as enginePatchAgent, queryDb } from '@/lib/engine/client'
import { sendForemanTurnAsMember } from '@/lib/foreman/member-turn'
import { fakeSupabase, type SupabaseCall } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'

import { renameBox, deleteBox } from './box.service'
import { resolveAgentTarget } from './chat.service'
import { dispatchAccountTool } from './mcp-account.service'
import { dispatchKnowledgeTool } from './mcp-knowledge.service'
import { listCatalogServices, uninstallService } from './services.service'

vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/lib/apps/slack/profile', () => ({ followCoworkerInSlack: vi.fn(async () => {}) }))
vi.mock('@/lib/engine/client')
vi.mock('./workspace-engine.service', () => ({ findWorkspaceEngine: vi.fn(), getConnectionForAgent: vi.fn(), getWorkspaceConnection: vi.fn() }))
vi.mock('./agent.service', () => ({ changeAgentHandle: vi.fn(), createAgent: vi.fn(), deleteAgent: vi.fn(), moveAgentToBox: vi.fn(), renameAgent: vi.fn() }))
vi.mock('./agent-setup.service', () => ({ declareService: vi.fn(), installServiceSlugs: vi.fn() }))
vi.mock('./chat.service', () => ({ ensureSessionRow: vi.fn(), resolveAgentTarget: vi.fn() }))
vi.mock('./services.service', () => ({
    allocateServiceInstance: vi.fn(),
    listCatalogServices: vi.fn(async () => []),
    listInstalledServices: vi.fn(),
    loadManifest: vi.fn(),
    searchCatalogServices: vi.fn(),
    toAuthMethodSummaries: vi.fn(() => []),
    uninstallService: vi.fn(),
}))
vi.mock('./mcp-knowledge.service', () => ({ dispatchKnowledgeTool: vi.fn(async () => ({ handled: 'knowledge' })) }))
vi.mock('./box.service', () => ({ deleteBox: vi.fn(), renameBox: vi.fn() }))
vi.mock('@/lib/foreman/box-tools', () => ({ dispatchBoxTool: vi.fn() }))
vi.mock('@/lib/foreman/member-turn', () => ({ sendForemanTurnAsMember: vi.fn() }))

const WORKSPACE_ID = 7
const ACTOR = workspaceActor(WORKSPACE_ID)
const AGENT_ID = '00000000-0000-4000-8000-000000000001'
const CONN = { baseUrl: 'https://engine.test', apiKey: null }

function eqValue(calls: readonly SupabaseCall[], column: string): unknown {
    return calls.find(call => call.method === 'eq' && call.args[0] === column)?.args[1]
}

function resolveRow(table: string, calls: readonly SupabaseCall[]) {
    if (table === 'agents' && eqValue(calls, 'id') === AGENT_ID) return { data: { id: AGENT_ID, workspace_id: WORKSPACE_ID, kind: 'coworker', space_id: 'box-own', engine_agent_id: 'eng-1' } }
    if (table === 'spaces') return { data: [{ id: 'box-own', name: 'Sales', workspace_id: WORKSPACE_ID, visibility: 'workspace' }] }
    return undefined
}

const call = (name: string, args: Record<string, unknown>) => dispatchAccountTool(ACTOR, name, args)

// What the account MCP server accepts and refuses for each argument, and what it answers, pinned before
// its dispatcher reads its arguments through zod schemas: a valid call answers the same, an invalid one
// is refused with the same message.
describe('dispatchAccountTool arguments', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        withServiceRole(fakeSupabase(resolveRow))
        vi.mocked(resolveAgentTarget).mockResolvedValue({ conn: CONN, engineAgentId: 'eng-1' } as never)
    })

    describe('a required string', () => {
        it.each([
            ['rename_box', { name: 'New' }, 'spaceId'],
            ['rename_box', { spaceId: 'box-own' }, 'name'],
            ['rename_box', { spaceId: 3, name: 'New' }, 'spaceId'],
            ['rename_box', { spaceId: '', name: 'New' }, 'spaceId'],
            ['get_agent', {}, 'agentId'],
            ['delete_agent', { confirm: true }, 'agentId'],
            ['list_skills', { agentId: 42 }, 'agentId'],
            ['get_skill', { agentId: AGENT_ID }, 'slug'],
            ['read_skill_file', { agentId: AGENT_ID, slug: 's' }, 'path'],
            ['run_schedule_now', { agentId: AGENT_ID }, 'slug'],
            ['test_trigger', { agentId: AGENT_ID }, 'slug'],
            ['get_run', { agentId: AGENT_ID }, 'runId'],
            ['db_query', { agentId: AGENT_ID }, 'sql'],
            ['list_space_tables', {}, 'spaceId'],
            ['attach_connector', { agentId: AGENT_ID }, 'slug'],
            ['send_message', { message: 'hi' }, 'agentId'],
            ['send_message', { agentId: 'foreman' }, 'message'],
        ])('%s refuses %j for want of %s', async (name, args, field) => {
            await expect(call(name, args)).rejects.toThrow(`Missing required argument: ${field}`)
        })

        it('is read before the Chief of Staff is asked anything', async () => {
            await expect(call('send_message', { agentId: 'foreman', message: '' })).rejects.toThrow('Missing required argument: message')
            expect(sendForemanTurnAsMember).not.toHaveBeenCalled()
        })
    })

    describe('a confirmation', () => {
        it('is asked for before anything else, and only a literal true gives it', async () => {
            await expect(call('delete_box', {})).rejects.toThrow('This deletes the Box for good')
            await expect(call('delete_box', { spaceId: 'box-own', confirm: 'true' })).rejects.toThrow('This deletes the Box for good')
            await expect(call('delete_box', { confirm: true })).rejects.toThrow('Missing required argument: spaceId')
            expect(deleteBox).not.toHaveBeenCalled()
        })

        it.each([
            ['delete_skill', 'the skill and its reference files'],
            ['delete_schedule', 'the scheduled task'],
            ['delete_trigger', 'the webhook trigger and its URL'],
            ['detach_connector', 'the app, its tools and its credentials'],
        ])('%s names what it deletes', async (name, what) => {
            await expect(call(name, { agentId: AGENT_ID, slug: 's' })).rejects.toThrow(`This deletes ${what} for good`)
        })
    })

    describe('answers to valid calls', () => {
        it('renames and deletes a Box', async () => {
            await expect(call('rename_box', { spaceId: 'box-own', name: 'New' })).resolves.toEqual({ spaceId: 'box-own', renamed: true })
            expect(renameBox).toHaveBeenCalledWith(ACTOR, 'box-own', 'New')
            await expect(call('delete_box', { spaceId: 'box-own', confirm: true })).resolves.toEqual({ spaceId: 'box-own', deleted: true })
            expect(deleteBox).toHaveBeenCalledWith(ACTOR, 'box-own')
        })

        it('detaches an app by key, else by slug, and needs one of them', async () => {
            await expect(call('detach_connector', { agentId: AGENT_ID, confirm: true })).rejects.toThrow('Pass key (from list_agent_connectors) or slug.')
            await expect(call('detach_connector', { agentId: AGENT_ID, slug: 'gmail', confirm: true })).resolves.toEqual({ key: 'gmail', detached: true })
            await expect(call('detach_connector', { agentId: AGENT_ID, key: 'gmail@2', slug: 'gmail', confirm: true })).resolves.toEqual({ key: 'gmail@2', detached: true })
            expect(vi.mocked(uninstallService).mock.calls.map(args => args[1])).toEqual(['gmail', 'gmail@2'])
        })

        it('hands a name no family of this file knows to the next one, arguments untouched', async () => {
            await expect(call('list_brain_pages', { tags: ['a'] })).resolves.toEqual({ handled: 'knowledge' })
            expect(dispatchKnowledgeTool).toHaveBeenCalledWith(ACTOR, 'list_brain_pages', { tags: ['a'] })
        })
    })

    describe('numbers', () => {
        it('clamps a run listing between 1 and 200, and reads anything but a number as the default', async () => {
            vi.mocked(listRuns).mockResolvedValue([])
            for (const limit of [500, 0, 7.9, '50', undefined]) await call('list_runs', { agentId: AGENT_ID, limit }).catch(() => undefined)
            expect(vi.mocked(listRuns).mock.calls.map(args => args[2])).toEqual([{ limit: 200 }, { limit: 1 }, { limit: 7 }, { limit: 20 }, { limit: 20 }])
        })

        it('clamps a query between 1 and 1000 rows, 100 by default, and keeps only the scalar params', async () => {
            vi.mocked(queryDb).mockResolvedValue({ columns: [], rows: [] } as never)
            await call('db_query', { agentId: AGENT_ID, sql: 'select 1', limit: 5000, params: [1, 'a', null, true, { x: 1 }, [2]] })
            await call('db_query', { agentId: AGENT_ID, sql: 'select 1', params: 'nope' })
            expect(vi.mocked(queryDb).mock.calls.map(args => args[2])).toEqual([
                { sql: 'select 1', params: [1, 'a', null, true], limit: 1000 },
                { sql: 'select 1', params: [], limit: 100 },
            ])
        })

        it('clamps a catalog page, and never reads a negative offset', async () => {
            await call('list_connectors', { limit: 999, offset: -5, category: '' }).catch(() => undefined)
            await call('list_connectors', { offset: 12.7, category: 'crm' }).catch(() => undefined)
            expect(vi.mocked(listCatalogServices).mock.calls.map(args => args[0])).toEqual([
                { category: undefined, limit: 200, offset: 0, except: expect.any(Array) },
                { category: 'crm', limit: 60, offset: 12, except: expect.any(Array) },
            ])
        })

        it('refuses an offset into a skill file that is not a whole number from 0', async () => {
            for (const offset of [-1, 1.5, '3']) await expect(call('read_skill_file', { agentId: AGENT_ID, slug: 's', path: 'p', offset })).rejects.toThrow('offset must be a non-negative integer.')
        })
    })

    describe('lists', () => {
        it('runs either one statement or a list of them, dropping the entries with no sql', async () => {
            vi.mocked(executeDb).mockResolvedValue({ changes: 0 } as never)
            await expect(call('db_execute', { agentId: AGENT_ID })).rejects.toThrow('Provide either sql (one statement) or statements (several, applied atomically).')
            await expect(call('db_execute', { agentId: AGENT_ID, statements: [{ sql: '' }, 'x'] })).rejects.toThrow('Provide either sql')
            await call('db_execute', { agentId: AGENT_ID, statements: [{ sql: 'a', params: [1, {}] }, { sql: '' }, 'x', null] })
            await call('db_execute', { agentId: AGENT_ID, sql: 'b', params: [true] })
            expect(vi.mocked(executeDb).mock.calls.map(args => args[2])).toEqual([
                { sql: undefined, params: [], statements: [{ sql: 'a', params: [1] }] },
                { sql: 'b', params: [true], statements: undefined },
            ])
        })

        it('writes memories one by one, and refuses a list that is empty or holds an empty one', async () => {
            await expect(call('write_memory', { agentId: AGENT_ID, memories: [] })).rejects.toThrow('memories must be a non-empty array of { content, kind?, tags? }.')
            await expect(call('write_memory', { agentId: AGENT_ID, memories: 'x' })).rejects.toThrow('memories must be a non-empty array')
            await expect(call('write_memory', { agentId: AGENT_ID, memories: [{ content: 'a' }, { content: '  ' }] })).rejects.toThrow('memories[1].content must be a non-empty string.')

            vi.mocked(createMemory).mockResolvedValueOnce({ id: 'm1' }).mockRejectedValueOnce(new Error('embed failed'))
            await expect(call('write_memory', { agentId: AGENT_ID, memories: [{ content: 'a', kind: 'fact', tags: ['t', 3] }, { content: 'b', kind: 4 }] })).resolves.toEqual({ written: 1, ids: ['m1'], failed: [{ index: 1, error: 'embed failed' }] })
            expect(vi.mocked(createMemory).mock.calls.map(args => args[2])).toEqual([{ content: 'a', kind: 'fact', tags: ['t'] }, { content: 'b' }])
        })

        it('refuses skill files that are not a list of paths and contents', async () => {
            await expect(call('upsert_skill', { agentId: AGENT_ID, name: 'n', body: 'b', files: 'x' })).rejects.toThrow('files must be an array, e.g. [{"path": "references/api.md", "content": "…"}].')
            await expect(call('upsert_skill', { agentId: AGENT_ID, name: 'n', body: 'b', files: [{ path: 'a.md', content: 'x' }, { path: '', content: 'y' }] })).rejects.toThrow('files[1] needs a non-empty "path" and a "content" string.')
        })
    })

    describe('enums', () => {
        it('reads trigger methods in any case, once each, and refuses an empty list or an unknown one', async () => {
            await expect(call('upsert_trigger', { agentId: AGENT_ID, name: 'n', body: 'b', methods: [] })).rejects.toThrow('methods must be a non-empty array of: ')
            await expect(call('upsert_trigger', { agentId: AGENT_ID, name: 'n', body: 'b', methods: ['FETCH'] })).rejects.toThrow('Unknown HTTP method "FETCH"')
            await call('upsert_trigger', { agentId: AGENT_ID, name: 'n', body: 'b', methods: ['post', 'POST', 'get'] }).catch(() => undefined)
            expect(vi.mocked(createTrigger).mock.calls[0][2]).toMatchObject({ name: 'n', body: 'b', methods: ['POST', 'GET'] })
        })

        it('needs a name and a body to create a trigger, not to update one', async () => {
            await expect(call('upsert_trigger', { agentId: AGENT_ID, body: 'b' })).rejects.toThrow('Missing required argument: name')
            await expect(call('upsert_trigger', { agentId: AGENT_ID, name: 'n' })).rejects.toThrow('Missing required argument: body')
        })

        it('tests a trigger with a method it accepts only', async () => {
            vi.mocked(getTrigger).mockResolvedValue({ slug: 'hook', methods: ['POST'], enabled: true, token: 't' } as never)
            await expect(call('test_trigger', { agentId: AGENT_ID, slug: 'hook', method: 'fetch' })).rejects.toThrow('Unknown HTTP method "fetch"')
            await expect(call('test_trigger', { agentId: AGENT_ID, slug: 'hook', method: 'get' })).rejects.toThrow('This trigger does not accept GET. It accepts: POST.')
        })

        it('asks a new scheduled task for a cron or a time before its name', async () => {
            await expect(call('upsert_schedule', { agentId: AGENT_ID, body: 'b' })).rejects.toThrow('A new scheduled task needs either cron (recurring) or runAt (one-off)')
            await expect(call('upsert_schedule', { agentId: AGENT_ID, body: 'b', cron: '0 9 * * *' })).rejects.toThrow('Missing required argument: name')
        })
    })

    describe('objects', () => {
        it('refuses an empty soul and a malformed setup', async () => {
            await expect(call('update_agent', { agentId: AGENT_ID, soul: '  ' })).rejects.toThrow('soul cannot be empty.')
            await expect(call('update_agent', { agentId: AGENT_ID, setup: 'yes' })).rejects.toThrow('setup must be an object, e.g. {"required": true, "prompt": "..."}.')
            await expect(call('update_agent', { agentId: AGENT_ID, setup: { required: 'yes' } })).rejects.toThrow('setup.required must be true or false.')
        })

        // A model that follows a closed schema can only send `tools: {}`, which used to answer `updated: []`
        // as if done (RER-742).
        it('refuses capability switches that change nothing, and never patches the engine for them', async () => {
            await expect(call('update_agent', { agentId: AGENT_ID, tools: {} })).rejects.toThrow('tools names no switch.')
            await expect(call('update_agent', { agentId: AGENT_ID, tools: { callagent: true } })).rejects.toThrow('Unknown tools switch "callagent".')
            await expect(call('update_agent', { agentId: AGENT_ID, tools: { callAgent: 'yes' } })).rejects.toThrow('tools.callAgent must be true or false.')
            await expect(call('update_agent', { agentId: AGENT_ID, selfImprovement: {} })).rejects.toThrow('selfImprovement names no switch.')
            await expect(call('create_agent', { name: 'Scout', tools: {} })).rejects.toThrow('tools names no switch.')
            expect(enginePatchAgent).not.toHaveBeenCalled()
        })

        it('switches a capability on and says so', async () => {
            vi.mocked(enginePatchAgent).mockResolvedValue({} as never)
            const result = await call('update_agent', { agentId: AGENT_ID, tools: { callAgent: true } })
            expect(enginePatchAgent).toHaveBeenCalledWith(CONN, 'eng-1', { tools: { callAgent: true } })
            expect(result).toMatchObject({ agentId: AGENT_ID, updated: ['tools'] })
        })
    })
})
