import { ENGINE_CAPABILITY_FILES_STREAM, ENGINE_CAPABILITY_MESSAGE_PAGE, ENGINE_CAPABILITY_VAULT, MESSAGE_NOT_FOUND } from '@rerun/contracts'
import * as contracts from '@rerun/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as engine from './client'

const conn = { baseUrl: 'https://engine.test', apiKey: 'k' }

type SentCall = { url: string; method: string; body: unknown; headers: Record<string, string> }

function stubFetch(answer: (url: string, init: RequestInit) => Response = () => Response.json({})) {
    const sent: SentCall[] = []
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit = {}) => {
            const raw = init.body
            sent.push({
                url: String(url),
                method: init.method ?? 'GET',
                body: typeof raw === 'string' ? JSON.parse(raw) : raw === undefined ? undefined : raw,
                headers: (init.headers ?? {}) as Record<string, string>,
            })
            return answer(String(url), init)
        })
    )
    return sent
}

afterEach(() => vi.unstubAllGlobals())

// What each call sends, pinned before the client is split by domain: the route, the method and the body.
describe('engine client routes', () => {
    const files = '/agents/a1/files'
    const cases: [string, () => Promise<unknown>, string, string, unknown?][] = [
        ['listConnections', () => engine.listConnections(conn), 'GET', '/connections'],
        ['listConnections fresh', () => engine.listConnections(conn, {}, { fresh: true }), 'GET', '/connections?fresh=1'],
        ['setBoxDefault', () => engine.setBoxDefault(conn, { connectionId: 'c1', model: 'm' }), 'PUT', '/connections/default', { connectionId: 'c1', model: 'm' }],
        ['setBoxDefault cleared', () => engine.setBoxDefault(conn, null), 'DELETE', '/connections/default'],
        ['setBoxBackups', () => engine.setBoxBackups(conn, [] as never), 'PUT', '/connections/backups', []],
        ['createConnection', () => engine.createConnection(conn, { provider: 'openai', name: 'x' } as never), 'POST', '/connections', { provider: 'openai', name: 'x' }],
        ['updateConnectionKeys', () => engine.updateConnectionKeys(conn, 'c1', { remove: ['K'] }), 'PATCH', '/connections/c1/keys', { remove: ['K'] }],
        ['getConnectionUsage', () => engine.getConnectionUsage(conn, 'c1'), 'GET', '/connections/c1/usage'],
        ['probeCustomEndpoint', () => engine.probeCustomEndpoint(conn, { baseUrl: 'http://x' } as never), 'POST', '/connections/probe', { baseUrl: 'http://x' }],
        ['getAgent', () => engine.getAgent(conn, 'a1'), 'GET', '/agents/a1'],
        ['getAgentKeys', () => engine.getAgentKeys(conn, 'a1'), 'GET', '/agents/a1/keys'],
        ['updateAgentKeys', () => engine.updateAgentKeys(conn, 'a1', { set: { K: 'v' } }), 'PATCH', '/agents/a1/keys', { set: { K: 'v' } }],
        ['activateAgentAutomations', () => engine.activateAgentAutomations(conn, 'a1'), 'POST', '/agents/a1/automations/activate'],
        ['patchMcpServers', () => engine.patchMcpServers(conn, 'a1', { remove: ['s'] }), 'PATCH', '/agents/a1/mcp-servers', { remove: ['s'] }],
        ['putMcpToken', () => engine.putMcpToken(conn, 'a1', 'srv', { accessToken: 't' }), 'PUT', '/agents/a1/mcp/srv/token', { accessToken: 't' }],
        ['deleteMcpToken', () => engine.deleteMcpToken(conn, 'a1', 'srv'), 'DELETE', '/agents/a1/mcp/srv/token'],
        ['getMcpServerStatuses', () => engine.getMcpServerStatuses(conn, 'a1', ['x', 'y']), 'GET', '/agents/a1/mcp-servers/status?name=x&name=y'],
        ['listAgentTools', () => engine.listAgentTools(conn, 'a1'), 'GET', '/agents/a1/tools'],
        ['listDbTables', () => engine.listDbTables(conn, engine.agentDataBase('a1'), { counts: true }), 'GET', '/agents/a1/data/tables?counts=1'],
        ['queryDb', () => engine.queryDb(conn, engine.SPACE_DATA_BASE, { sql: 'select 1' } as never), 'POST', '/shared/data/query', { sql: 'select 1' }],
        ['executeDb', () => engine.executeDb(conn, engine.SPACE_DATA_BASE, { sql: 'delete' } as never), 'POST', '/shared/data/execute', { sql: 'delete' }],
        ['readDbTableRows', () => engine.readDbTableRows(conn, '/shared/data', 't 1', { limit: 5, offset: 0, sort: 'a', dir: 'desc', q: 'z', columns: ['a', 'b'] }), 'GET', '/shared/data/tables/t%201/rows?limit=5&offset=0&sort=a&dir=desc&q=z&columns=a%2Cb'],
        ['readDbTableGroups', () => engine.readDbTableGroups(conn, '/shared/data', 't', { groupBy: 'g', sum: 's' }), 'GET', '/shared/data/tables/t/groups?groupBy=g&sum=s'],
        ['updateDbTableRow', () => engine.updateDbTableRow(conn, '/shared/data', 't', 3, { a: 1 }), 'PATCH', '/shared/data/tables/t/rows/3', { values: { a: 1 } }],
        ['insertDbTableRow', () => engine.insertDbTableRow(conn, '/shared/data', 't', { a: 1 }), 'POST', '/shared/data/tables/t/rows', { values: { a: 1 } }],
        ['deleteDbTableRows', () => engine.deleteDbTableRows(conn, '/shared/data', 't', [1, 2]), 'DELETE', '/shared/data/tables/t/rows', { rowids: [1, 2] }],
        ['dropDbTable', () => engine.dropDbTable(conn, '/shared/data', 't'), 'DELETE', '/shared/data/tables/t'],
        ['purgeDbTable', () => engine.purgeDbTable(conn, '/shared/data', 't'), 'POST', '/shared/data/tables/t/purge'],
        ['listRowFiles', () => engine.listRowFiles(conn, '/shared/data', 't', 4), 'GET', '/shared/data/tables/t/rows/4/files'],
        ['deleteRowFile', () => engine.deleteRowFile(conn, '/shared/data', 't', 'f1'), 'DELETE', '/shared/data/tables/t/files/f1'],
        ['readTableSources', () => engine.readTableSources(conn, '/shared/data', []), 'POST', '/shared/data/sources', { rows: [] }],
        ['listTableViews', () => engine.listTableViews(conn, '/shared/data', 't'), 'GET', '/shared/data/tables/t/views'],
        ['saveTableView new', () => engine.saveTableView(conn, '/shared/data', 't', { name: 'v' } as never), 'POST', '/shared/data/tables/t/views', { name: 'v' }],
        ['saveTableView existing', () => engine.saveTableView(conn, '/shared/data', 't', { name: 'v' } as never, 'v1'), 'PUT', '/shared/data/tables/t/views/v1', { name: 'v' }],
        ['deleteTableView', () => engine.deleteTableView(conn, '/shared/data', 't', 'v1'), 'DELETE', '/shared/data/tables/t/views/v1'],
        ['searchWorkspace', () => engine.searchWorkspace(conn, 'q', ['a1', 'a2']), 'GET', '/search?q=q&agents=a1%2Ca2'],
        ['planAgentArchive', () => engine.planAgentArchive(conn, 'a1', ['x', 'y']), 'GET', '/agents/a1/archive/plan?exclude=x&exclude=y'],
        ['duplicateAgent', () => engine.duplicateAgent(conn, 'a1', { name: 'b' }), 'POST', '/agents/a1/duplicate', { name: 'b' }],
        ['listSessions', () => engine.listSessions(conn, 'a1'), 'GET', '/agents/a1/sessions'],
        ['deleteSessionMessage', () => engine.deleteSessionMessage(conn, 'a1', 's1', 'm1'), 'DELETE', '/agents/a1/sessions/s1/messages/m1'],
        ['setSessionArchived', () => engine.setSessionArchived(conn, 'a1', 's1', true), 'PATCH', '/agents/a1/sessions/s1', { archived: true }],
        ['deleteSession', () => engine.deleteSession(conn, 'a1', 's1'), 'DELETE', '/agents/a1/sessions/s1'],
        ['askSideQuestion', () => engine.askSideQuestion(conn, 'a1', { question: 'why' } as never), 'POST', '/agents/a1/side-question', { question: 'why' }],
        ['reconnectRun', () => engine.reconnectRun(conn, 'a1', 'r1'), 'GET', '/agents/a1/runs/r1/stream'],
        ['listMemories', () => engine.listMemories(conn, 'a1'), 'GET', '/agents/a1/memories'],
        ['createMemory', () => engine.createMemory(conn, 'a1', { content: 'c' }), 'POST', '/agents/a1/memories', { content: 'c' }],
        ['recallMemories', () => engine.recallMemories(conn, 'a1', { query: 'q' }), 'POST', '/agents/a1/memories/recall', { query: 'q' }],
        ['clearMemories', () => engine.clearMemories(conn, 'a1'), 'DELETE', '/agents/a1/memories'],
        ['updateMemory', () => engine.updateMemory(conn, 'a1', 'm1', 'c'), 'PATCH', '/agents/a1/memories/m1', { content: 'c' }],
        ['deleteMemory', () => engine.deleteMemory(conn, 'a1', 'm1'), 'DELETE', '/agents/a1/memories/m1'],
        ['listFiles', () => engine.listFiles(conn, files, 'a b'), 'GET', '/agents/a1/files?path=a%20b'],
        ['readFileText', () => engine.readFileText(conn, files, 'n.md', 10), 'GET', '/agents/a1/files/read?path=n.md&offset=10'],
        ['writeFileText', () => engine.writeFileText(conn, files, 'n.md', 'x'), 'PUT', '/agents/a1/files', { path: 'n.md', content: 'x' }],
        ['moveFile', () => engine.moveFile(conn, files, 'a', 'b'), 'POST', '/agents/a1/files/move', { from: 'a', to: 'b' }],
        ['makeDir', () => engine.makeDir(conn, files, 'd'), 'POST', '/agents/a1/files/dir', { path: 'd' }],
        ['deleteFile', () => engine.deleteFile(conn, files, 'n.md'), 'DELETE', '/agents/a1/files?path=n.md'],
        ['fetchRawFile', () => engine.fetchRawFile(conn, engine.SHARED_FILES_BASE, 'n.md'), 'GET', '/shared/files/raw?path=n.md'],
        ['fetchFolderZip', () => engine.fetchFolderZip(conn, engine.SHARED_FILES_BASE, 'd'), 'GET', '/shared/files/zip?path=d'],
        ['readMemberInstructions', () => engine.readMemberInstructions(conn, 'u1'), 'GET', '/members/u1/instructions'],
        ['saveMemberInstructions', () => engine.saveMemberInstructions(conn, 'u1', 'be brief'), 'PUT', '/members/u1/instructions', { instructions: 'be brief' }],
        ['getForemanCheckins', () => engine.getForemanCheckins(conn), 'GET', '/agents/foreman/checkins'],
        ['runForemanCheckin', () => engine.runForemanCheckin(conn), 'POST', '/agents/foreman/checkins/run'],
        ['startDesktop', () => engine.startDesktop(conn, 'a1', 'Europe/Paris'), 'POST', '/agents/a1/desktop/session', { timeZone: 'Europe/Paris' }],
        ['openDesktopApp', () => engine.openDesktopApp(conn, 'a1', 'browser' as never), 'POST', '/agents/a1/desktop/apps', { app: 'browser' }],
        ['startTakeover', () => engine.startTakeover(conn, 'a1'), 'POST', '/agents/a1/desktop/takeover', {}],
        ['finishTakeover', () => engine.finishTakeover(conn, 'a1', { keepOpen: true }), 'DELETE', '/agents/a1/desktop/takeover?keepOpen=1'],
        ['listSkills', () => engine.listSkills(conn, 'a1'), 'GET', '/agents/a1/skills'],
        ['listSkillSummaries', () => engine.listSkillSummaries(conn, 'a1'), 'GET', '/agents/a1/skills?summary=1'],
        ['createSkill', () => engine.createSkill(conn, 'a1', { name: 'n', description: 'd', body: 'b' }), 'POST', '/agents/a1/skills', { name: 'n', description: 'd', body: 'b' }],
        ['importSkill', () => engine.importSkill(conn, 'a1', 'md', [], { slug: 's', overwrite: true }), 'POST', '/agents/a1/skills/import', { content: 'md', files: [], slug: 's', overwrite: true }],
        ['updateSkill', () => engine.updateSkill(conn, 'a1', 's', { body: 'b' }), 'PATCH', '/agents/a1/skills/s', { body: 'b' }],
        ['deleteSkill', () => engine.deleteSkill(conn, 'a1', 's'), 'DELETE', '/agents/a1/skills/s'],
        ['fetchSkillArchive', () => engine.fetchSkillArchive(conn, 'a1', 's'), 'GET', '/agents/a1/skills/s/archive'],
        ['listSkillProposals', () => engine.listSkillProposals(conn, 'a1', 's 1'), 'GET', '/agents/a1/skill-proposals?session=s%201'],
        ['decideSkillProposal', () => engine.decideSkillProposal(conn, 'a1', 'p1', 'dismiss'), 'POST', '/agents/a1/skill-proposals/p1/dismiss'],
        ['listSchedules', () => engine.listSchedules(conn, 'a1'), 'GET', '/agents/a1/schedules'],
        ['createSchedule', () => engine.createSchedule(conn, 'a1', { name: 'n', body: 'b', cron: '* * * * *' }), 'POST', '/agents/a1/schedules', { name: 'n', body: 'b', cron: '* * * * *' }],
        ['getSchedule', () => engine.getSchedule(conn, 'a1', 's'), 'GET', '/agents/a1/schedules/s'],
        ['updateSchedule', () => engine.updateSchedule(conn, 'a1', 's', { enabled: false }), 'PATCH', '/agents/a1/schedules/s', { enabled: false }],
        ['runScheduleNow', () => engine.runScheduleNow(conn, 'a1', 's'), 'POST', '/agents/a1/schedules/s/run'],
        ['deleteSchedule', () => engine.deleteSchedule(conn, 'a1', 's'), 'DELETE', '/agents/a1/schedules/s'],
        ['listTriggers', () => engine.listTriggers(conn, 'a1'), 'GET', '/agents/a1/triggers'],
        ['createTrigger', () => engine.createTrigger(conn, 'a1', { name: 'n', body: 'b' }), 'POST', '/agents/a1/triggers', { name: 'n', body: 'b' }],
        ['getTrigger', () => engine.getTrigger(conn, 'a1', 't'), 'GET', '/agents/a1/triggers/t'],
        ['updateTrigger', () => engine.updateTrigger(conn, 'a1', 't', { enabled: true }), 'PATCH', '/agents/a1/triggers/t', { enabled: true }],
        ['rotateTriggerToken', () => engine.rotateTriggerToken(conn, 'a1', 't'), 'POST', '/agents/a1/triggers/t/rotate'],
        ['deleteTrigger', () => engine.deleteTrigger(conn, 'a1', 't'), 'DELETE', '/agents/a1/triggers/t'],
        ['runHeldMessage', () => engine.runHeldMessage(conn, 'a1', 's1'), 'POST', '/agents/a1/sessions/s1/held/run'],
        ['getEngineHealth', () => engine.getEngineHealth(conn), 'GET', '/health'],
        ['getMachineResources', () => engine.getMachineResources(conn), 'GET', '/resources'],
        ['getEngineDoctor', () => engine.getEngineDoctor(conn), 'GET', '/doctor'],
        ['requestEngineUpdate', () => engine.requestEngineUpdate(conn, true), 'POST', '/update', { force: true }],
        ['listRuns', () => engine.listRuns(conn, 'a1', { limit: 5, sessionId: 's1', status: 'running' as never, triggerSlug: 'h' }), 'GET', '/agents/a1/runs?limit=5&session=s1&status=running&triggerSlug=h'],
        ['listRuns bare', () => engine.listRuns(conn, 'a1'), 'GET', '/agents/a1/runs'],
        ['getRun', () => engine.getRun(conn, 'a1', 'r1'), 'GET', '/agents/a1/runs/r1'],
        ['getRunSteps', () => engine.getRunSteps(conn, 'a1', 'r1'), 'GET', '/agents/a1/runs/r1/steps'],
        ['getRunTools', () => engine.getRunTools(conn, 'a1', 'r1'), 'GET', '/agents/a1/runs/r1/tools'],
        ['getAgentUsage', () => engine.getAgentUsage(conn, 'a1', '7d'), 'GET', '/agents/a1/usage?range=7d'],
        ['listUsageRuns', () => engine.listUsageRuns(conn, { from: 'f', to: 't' } as never, ['a1']), 'GET', '/usage/runs?from=f&to=t&agents=a1'],
        ['recordAuditEvent', () => engine.recordAuditEvent(conn, { action: 'x' } as never), 'POST', '/audit/events', { action: 'x' }],
        ['listAuditEvents', () => engine.listAuditEvents(conn, { from: 'f', to: 't' }), 'GET', '/audit/events?from=f&to=t'],
        ['getAgentStats', () => engine.getAgentStats(conn, 'a1', { dataset: 'runs', metric: 'count', groupBy: 'day', range: '7d' } as never), 'GET', '/agents/a1/stats?dataset=runs&metric=count&groupBy=day&range=7d'],
        ['cancelRun', () => engine.cancelRun(conn, 'a1', 'r1'), 'POST', '/agents/a1/runs/r1/cancel'],
        ['listBrainPages', () => engine.listBrainPages(conn), 'GET', '/brain/pages'],
        ['searchBrain', () => engine.searchBrain(conn, { query: 'q', limit: 3, tags: ['a', 'b'], spaceId: 'sp' }), 'GET', '/brain/search?q=q&limit=3&tags=a%2Cb&spaceId=sp'],
        ['readBrainPage', () => engine.readBrainPage(conn, 'p'), 'GET', '/brain/pages/p'],
        ['writeBrainPage', () => engine.writeBrainPage(conn, 'p', { content: 'c' } as never), 'PUT', '/brain/pages/p', { content: 'c' }],
        ['setBrainPageMeta', () => engine.setBrainPageMeta(conn, 'p', { tags: [] } as never), 'PATCH', '/brain/pages/p/meta', { tags: [] }],
        ['deleteBrainPage', () => engine.deleteBrainPage(conn, 'p'), 'DELETE', '/brain/pages/p'],
        ['listBrainSkills', () => engine.listBrainSkills(conn), 'GET', '/brain/skills'],
        ['shareSkillToBrain', () => engine.shareSkillToBrain(conn, 'a1', 's', 'user:u'), 'POST', '/brain/skills/share', { agentId: 'a1', slug: 's', author: 'user:u' }],
        ['setBrainSkillAudience', () => engine.setBrainSkillAudience(conn, 's', { kind: 'workspace' } as never), 'PUT', '/brain/skills/s/audience', { audience: { kind: 'workspace' } }],
        ['listBrainFileMeta', () => engine.listBrainFileMeta(conn), 'GET', '/brain/files/meta'],
        ['setBrainAgentBoxes', () => engine.setBrainAgentBoxes(conn, { a1: 'b1' }), 'PUT', '/brain/agent-boxes', { boxes: { a1: 'b1' } }],
        ['readBrainRevision', () => engine.readBrainRevision(conn, 'p', 'r1'), 'GET', '/brain/pages/p/revisions/r1'],
        ['revertBrainPage', () => engine.revertBrainPage(conn, 'p', 'r1', 'user:u', 'h'), 'POST', '/brain/pages/p/revert/r1', { author: 'user:u', expectedHash: 'h' }],
        ['confirmBrainSections', () => engine.confirmBrainSections(conn, 'p', null), 'POST', '/brain/pages/p/confirm', { headings: null }],
        ['listBrainProposals', () => engine.listBrainProposals(conn, 'pending' as never), 'GET', '/brain/proposals?status=pending'],
        ['countBrainProposals', () => engine.countBrainProposals(conn), 'GET', '/brain/proposals/count'],
        ['decideBrainProposal', () => engine.decideBrainProposal(conn, 'p1', 'accept', {} as never), 'POST', '/brain/proposals/p1/accept', {}],
        ['seedBrain', () => engine.seedBrain(conn, []), 'POST', '/brain/seed', { pages: [] }],
    ]

    it.each(cases)('%s', async (_name, call, method, path, body) => {
        const sent = stubFetch()
        await call().catch(() => undefined)
        expect(sent).toHaveLength(1)
        expect(sent[0]).toMatchObject({ method, url: `${conn.baseUrl}${path}` })
        if (body !== undefined) expect(sent[0].body).toEqual(body)
    })

    it('signs every call with the API key, and none without one', async () => {
        const sent = stubFetch()
        await engine.listSessions(conn, 'a1').catch(() => undefined)
        await engine.fetchRawFile({ baseUrl: conn.baseUrl, apiKey: null }, '/shared/files', 'n.md')
        expect(sent[0].headers).toMatchObject({ Authorization: 'Bearer k', 'Content-Type': 'application/json' })
        expect(sent[1].headers).not.toHaveProperty('Authorization')
    })

    it('builds the paths of the bases it exports', () => {
        expect(engine.agentDataBase('a/1')).toBe('/agents/a%2F1/data')
        expect(engine.agentFilesBase('a/1')).toBe('/agents/a%2F1/files')
        expect(engine.skillFilesBase('a1', 's/1')).toBe('/agents/a1/skills/s%2F1/files')
        expect([engine.SPACE_DATA_BASE, engine.SHARED_FILES_BASE]).toEqual(['/shared/data', '/shared/files'])
    })
})

describe('engine client answers', () => {
    it('reads a 204 as no body', async () => {
        stubFetch(() => new Response(null, { status: 204 }))
        await expect(engine.deleteSession(conn, 'a1', 's1')).resolves.toBeUndefined()
    })

    it('parses the body it was given', async () => {
        stubFetch(() => Response.json({ instructions: 'be brief' }))
        await expect(engine.readMemberInstructions(conn, 'u1')).resolves.toBe('be brief')
    })

    it('gives null where a route the engine may predate answers 404', async () => {
        stubFetch(() => new Response('nope', { status: 404 }))
        await expect(engine.getSession(conn, 'a1', 's1')).resolves.toBeNull()
        await expect(engine.getMachineResources(conn)).resolves.toBeNull()
        await expect(engine.getEngineDoctor(conn)).resolves.toBeNull()
        await expect(engine.getMcpServerStatuses(conn, 'a1', [])).resolves.toBeNull()
        await expect(engine.fetchEngineBytes(conn, '/captures/x.png')).resolves.toBeNull()
    })

    it('takes a delete of something already gone as done', async () => {
        stubFetch(() => new Response('gone', { status: 404 }))
        await expect(engine.deleteAgent(conn, 'a1')).resolves.toBeUndefined()
        await expect(engine.deleteFile(conn, '/shared/files', 'n.md')).resolves.toBeUndefined()
        await expect(engine.deleteSchedule(conn, 'a1', 's')).resolves.toBeUndefined()
        await expect(engine.deleteTrigger(conn, 'a1', 't')).resolves.toBeUndefined()
    })

    it('reads a transcript the engine refuses as empty', async () => {
        stubFetch(() => new Response('boom', { status: 500 }))
        await expect(engine.getSessionMessages(conn, 'a1', 's1')).resolves.toEqual([])
    })

    it('answers a side question refusal with its code and status', async () => {
        stubFetch(() => Response.json({ code: 'nothing-to-read' }, { status: 409 }))
        const result = await engine.askSideQuestion(conn, 'a1', { question: 'why' } as never)
        expect(result).toMatchObject({ status: 409 })
        expect(result).toHaveProperty('error')
    })

    it('hands back the raw response of a streamed route, whatever its status', async () => {
        stubFetch(() => new Response('down', { status: 503 }))
        expect((await engine.chat(conn, 'a1', { message: 'hi' })).status).toBe(503)
        expect((await engine.reconnectRun(conn, 'a1', 'r1')).status).toBe(503)
        expect((await engine.exportDbTable(conn, '/shared/data', 't', { format: 'csv' })).status).toBe(503)
        expect((await engine.fetchAgentArchive(conn, 'a1')).status).toBe(503)
    })
})

describe('engine client errors', () => {
    it('throws an EngineRequestError that carries the status, the route and the body in its message', async () => {
        stubFetch(() => new Response('{"error":"no such table"}', { status: 422 }))
        const err = await engine.listDbTables(conn, '/shared/data').catch((e: unknown) => e)
        expect(err).toBeInstanceOf(engine.EngineRequestError)
        expect(err).toMatchObject({ status: 422, name: 'EngineRequestError', message: 'rerun-engine GET /shared/data/tables failed: 422 {"error":"no such table"}' })
        expect(engine.engineErrorBody(err)).toEqual({ error: 'no such table' })
        expect(engine.engineRefusal(err)).toBe('no such table')
    })

    it('reads no body out of an error that carries none', () => {
        expect(engine.engineErrorBody(new engine.EngineRequestError('rerun-engine GET /x failed: 500 boom', 500))).toBeNull()
        expect(engine.engineErrorBody('boom')).toBeNull()
        expect(engine.engineRefusal(new engine.EngineRequestError('rerun-engine GET /x failed: 500 {"error":""}', 500))).toBeNull()
    })

    it('reads the body out of an EngineRequestError built from a message alone', () => {
        const err = new engine.EngineRequestError(`rerun-engine PUT /vault/i/agents/a failed: 409 ${JSON.stringify({ error: 'x', conflicts: [] })}`, 409)
        expect(engine.engineErrorBody(err)).toEqual({ error: 'x', conflicts: [] })
    })

    it('words the refusals of the routes that call fetch directly', async () => {
        stubFetch(() => new Response('boom', { status: 500 }))
        await expect(engine.deleteAgent(conn, 'a/1')).rejects.toThrow('rerun-engine DELETE /agents/a/1 failed: 500 boom')
        await expect(engine.deleteFile(conn, '/shared/files', 'n.md')).rejects.toThrow('rerun-engine DELETE /shared/files failed: 500 boom')
        await expect(engine.getSession(conn, 'a1', 's1')).rejects.toThrow('rerun-engine GET /agents/a1/sessions/s1 failed: 500')
        await expect(engine.deleteSchedule(conn, 'a1', 's')).rejects.toThrow('rerun-engine DELETE /agents/a1/schedules/s failed: 500 boom')
        await expect(engine.deleteTrigger(conn, 'a1', 't')).rejects.toThrow('rerun-engine DELETE /agents/a1/triggers/t failed: 500 boom')
        await expect(engine.getMachineResources(conn)).rejects.toThrow('rerun-engine GET /resources failed: 500')
        await expect(engine.getEngineDoctor(conn)).rejects.toThrow('rerun-engine GET /doctor failed: 500')
        await expect(engine.fetchSkillArchive(conn, 'a1', 's')).rejects.toThrow('Failed to download skill s: 500')
        await expect(engine.uploadFile(conn, '/shared/files', new File(['x'], 'n.md'), '')).rejects.toThrow('rerun-engine POST /shared/files/raw failed: 500 boom')
        await expect(engine.importAgentArchive(conn, new Blob(['x']), 'n', 'N')).rejects.toThrow('rerun-engine POST /agents/import failed: 500 boom')
    })

    it('keeps the status of a binary read the engine refuses', async () => {
        stubFetch(() => new Response('boom', { status: 500 }))
        const err = await engine.fetchEngineBytes(conn, '/captures/x.png').catch((e: unknown) => e)
        expect(err).toBeInstanceOf(engine.EngineRequestError)
        expect(err).toMatchObject({ status: 500, message: 'rerun-engine GET /captures/x.png failed: 500' })
    })

    it("words an import the engine refuses with the engine's own error", async () => {
        stubFetch(() => Response.json({ error: 'bad frontmatter' }, { status: 400 }))
        await expect(engine.importSkill(conn, 'a1', 'md')).rejects.toThrow('bad frontmatter')
        stubFetch(() => new Response('', { status: 400 }))
        await expect(engine.importSkill(conn, 'a1', 'md')).rejects.toThrow('Failed to import skill')
    })

    it('throws an EngineUploadError with the error the engine gave, or a generic one', async () => {
        const input = { dir: 'd', name: 'n.md', body: new ReadableStream<Uint8Array>(), size: 3 }
        stubFetch(() => Response.json({ error: 'disk full' }, { status: 507 }))
        const refused = await engine.uploadFileStream(conn, '/shared/files', input).catch((e: unknown) => e)
        expect(refused).toBeInstanceOf(engine.EngineUploadError)
        expect(refused).toMatchObject({ status: 507, message: 'disk full', name: 'EngineUploadError' })

        stubFetch(() => new Response('<html>', { status: 404 }))
        await expect(engine.uploadFileStream(conn, '/shared/files', input)).rejects.toMatchObject({ status: 404, message: 'rerun-engine upload failed: 404' })
    })

    it('sends a streamed upload with its name, folder and size in the query', async () => {
        const sent = stubFetch(() => Response.json({ path: 'd/n.md', bytes: 3 }))
        await expect(engine.uploadFileStream(conn, '/shared/files', { dir: 'd', name: 'n.md', body: new ReadableStream<Uint8Array>(), size: 3 })).resolves.toEqual({ path: 'd/n.md', bytes: 3 })
        expect(sent[0]).toMatchObject({ method: 'PUT', url: 'https://engine.test/shared/files/raw?name=n.md&dir=d&size=3' })
    })
})

describe('engine capabilities', () => {
    function stubBox(capabilities: string[] | null) {
        return stubFetch(url => {
            if (url.endsWith('/health')) return capabilities ? Response.json({ status: 'ok', activeAgents: 0, capabilities }) : new Response('down', { status: 503 })
            return Response.json({ messages: [] })
        })
    }

    it('answers from the capabilities the box lists on /health', async () => {
        const box = { baseUrl: 'https://caps-a.test', apiKey: null }
        stubBox([ENGINE_CAPABILITY_VAULT])
        expect(await engine.supportsVault(box)).toBe(true)
        expect(await engine.supportsStreamedUploads(box)).toBe(false)
    })

    it('reads /health once per box for five minutes, until it is forgotten', async () => {
        const box = { baseUrl: 'https://caps-b.test', apiKey: null }
        const sent = stubBox([ENGINE_CAPABILITY_FILES_STREAM])
        await engine.supportsStreamedUploads(box)
        await engine.supportsFolderZip(box)
        expect(sent.filter(call => call.url.endsWith('/health'))).toHaveLength(1)

        engine.forgetEngineCapabilities(box)
        await engine.supportsStreamedUploads(box)
        expect(sent.filter(call => call.url.endsWith('/health'))).toHaveLength(2)
    })

    it('keeps nothing from a box that did not answer', async () => {
        const box = { baseUrl: 'https://caps-c.test', apiKey: null }
        const sent = stubBox(null)
        expect(await engine.supportsVault(box)).toBe(false)
        expect(await engine.supportsVault(box)).toBe(false)
        expect(sent.filter(call => call.url.endsWith('/health'))).toHaveLength(2)
    })

    it('pages a conversation on a box that pages, and cuts the whole of it on one that predates paging', async () => {
        const paging = { baseUrl: 'https://caps-d.test', apiKey: null }
        const sentPaging = stubBox([ENGINE_CAPABILITY_MESSAGE_PAGE])
        await engine.getSessionMessagePage(paging, 'a1', 's1', { turns: 5, before: 'm9' }).catch(() => undefined)
        expect(sentPaging.at(-1)?.url).toBe('https://caps-d.test/agents/a1/sessions/s1/messages?turns=5&before=m9')

        const old = { baseUrl: 'https://caps-e.test', apiKey: null }
        const sentOld = stubBox([])
        await engine.getSessionMessagePage(old, 'a1', 's1', { turns: 5 }).catch(() => undefined)
        expect(sentOld.at(-1)?.url).toBe('https://caps-e.test/agents/a1/sessions/s1/messages')
    })

    it('reads a page whose cursor is gone as null, and any other refusal as an error', async () => {
        const box = { baseUrl: 'https://caps-f.test', apiKey: null }
        stubFetch(url => (url.endsWith('/health') ? Response.json({ status: 'ok', activeAgents: 0, capabilities: [ENGINE_CAPABILITY_MESSAGE_PAGE] }) : Response.json({ error: 'x', code: MESSAGE_NOT_FOUND }, { status: 404 })))
        await expect(engine.getSessionMessagePage(box, 'a1', 's1', { from: 'm1' })).resolves.toBeNull()

        stubFetch(url => (url.endsWith('/health') ? Response.json({ status: 'ok', activeAgents: 0, capabilities: [ENGINE_CAPABILITY_MESSAGE_PAGE] }) : new Response('boom', { status: 500 })))
        await expect(engine.getSessionMessagePage(box, 'a1', 's1', { from: 'm1' })).rejects.toMatchObject({ status: 500 })
    })

    // Written out on purpose rather than read from the client's table: a row of it pointing at the
    // wrong capability would send a write to a box that lacks the route, or hide what the box has.
    const CHECK_OF_CAPABILITY: Array<[string, string]> = [
        ['supportsStreamedUploads', contracts.ENGINE_CAPABILITY_FILES_STREAM],
        ['supportsFolderZip', contracts.ENGINE_CAPABILITY_FILES_ZIP],
        ['supportsMessageEdit', contracts.ENGINE_CAPABILITY_MESSAGE_EDIT],
        ['supportsMessagePaging', contracts.ENGINE_CAPABILITY_MESSAGE_PAGE],
        ['supportsSessionArchive', contracts.ENGINE_CAPABILITY_SESSION_ARCHIVE],
        ['supportsSideQuestion', contracts.ENGINE_CAPABILITY_SIDE_QUESTION],
        ['supportsForemanFiles', contracts.ENGINE_CAPABILITY_FOREMAN_FILES],
        ['supportsForemanCoworker', contracts.ENGINE_CAPABILITY_FOREMAN_COWORKER],
        ['supportsForemanAgent', contracts.ENGINE_CAPABILITY_FOREMAN_AGENT],
        ['supportsDesktop', contracts.ENGINE_CAPABILITY_DESKTOP],
        ['supportsOpencode', contracts.ENGINE_CAPABILITY_OPENCODE],
        ['supportsGrok', contracts.ENGINE_CAPABILITY_GROK],
        ['supportsCustomProvider', contracts.ENGINE_CAPABILITY_CUSTOM],
        ['supportsCustomHeaders', contracts.ENGINE_CAPABILITY_CUSTOM_HEADERS],
        ['supportsOpenaiBaseUrl', contracts.ENGINE_CAPABILITY_OPENAI_BASE_URL],
        ['supportsScheduleRename', contracts.ENGINE_CAPABILITY_SCHEDULE_RENAME],
        ['supportsMemoryUpdate', contracts.ENGINE_CAPABILITY_MEMORY_UPDATE],
        ['supportsMemberInstructions', contracts.ENGINE_CAPABILITY_MEMBER_INSTRUCTIONS],
        ['supportsBrainSearch', contracts.ENGINE_CAPABILITY_BRAIN_SEARCH],
        ['supportsBrainSkillAudience', contracts.ENGINE_CAPABILITY_BRAIN_SKILL_AUDIENCE],
        ['supportsScriptRoutines', contracts.ENGINE_CAPABILITY_SCRIPT_ROUTINES],
        ['supportsScheduleWeeks', contracts.ENGINE_CAPABILITY_SCHEDULE_WEEKS],
        ['supportsAutomationEffort', contracts.ENGINE_CAPABILITY_AUTOMATION_EFFORT],
        ['supportsMcpFileSecrets', contracts.ENGINE_CAPABILITY_MCP_FILE_SECRETS],
        ['supportsVault', contracts.ENGINE_CAPABILITY_VAULT],
        ['supportsVaultRename', contracts.ENGINE_CAPABILITY_VAULT_RENAME],
        ['supportsVaultInstance', contracts.ENGINE_CAPABILITY_VAULT_INSTANCE],
        ['supportsForemanVault', contracts.ENGINE_CAPABILITY_FOREMAN_VAULT],
        ['supportsServiceTarget', contracts.ENGINE_CAPABILITY_SERVICE_TARGET],
        ['supportsForemanCheckins', contracts.ENGINE_CAPABILITY_FOREMAN_CHECKINS],
        ['supportsRemoteComputers', contracts.ENGINE_CAPABILITY_REMOTE_COMPUTERS],
    ]

    it.each(CHECK_OF_CAPABILITY)('%s answers for its own capability and no other', async (check, capability) => {
        const box = { baseUrl: `https://only-${check.toLowerCase()}.test`, apiKey: null }
        stubBox([capability])
        const checks = engine as unknown as Record<string, (conn: typeof box) => Promise<boolean>>
        const answers = await Promise.all(CHECK_OF_CAPABILITY.map(async ([name]) => [name, await checks[name](box)] as const))
        expect(answers.filter(([, supported]) => supported).map(([name]) => name)).toEqual([check])
    })

    it('exports one check per capability the hub reads', () => {
        const checks = Object.keys(engine).filter(name => name.startsWith('supports'))
        expect(checks.sort()).toEqual(
            [
                'supportsAutomationEffort',
                'supportsBrainSearch',
                'supportsBrainSkillAudience',
                'supportsCustomHeaders',
                'supportsCustomProvider',
                'supportsDesktop',
                'supportsFolderZip',
                'supportsForemanAgent',
                'supportsForemanCheckins',
                'supportsForemanCoworker',
                'supportsForemanFiles',
                'supportsForemanVault',
                'supportsGrok',
                'supportsMcpFileSecrets',
                'supportsMemberInstructions',
                'supportsMemoryUpdate',
                'supportsMessageEdit',
                'supportsMessagePaging',
                'supportsOpenaiBaseUrl',
                'supportsOpencode',
                'supportsRemoteComputers',
                'supportsScheduleRename',
                'supportsScheduleWeeks',
                'supportsScriptRoutines',
                'supportsServiceTarget',
                'supportsSessionArchive',
                'supportsSideQuestion',
                'supportsStreamedUploads',
                'supportsVault',
                'supportsVaultInstance',
                'supportsVaultRename',
            ].sort()
        )
    })
})
