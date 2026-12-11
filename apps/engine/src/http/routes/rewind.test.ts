import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-rewind-'))
process.env.RERUN_API_KEY = ''

const { describe, expect, it, beforeAll } = await import('vitest')
const { mkdir, writeFile } = await import('node:fs/promises')
const { createServer } = await import('../server.js')
const { agentConfigSchema } = await import('../../agents/types.js')
const { writeAgentConfig } = await import('../../agents/config-write.js')
const { agentDir, workspaceDir } = await import('../../config/paths.js')
const { createSession } = await import('../../db/repos/sessions.js')
const { startRun } = await import('../../db/repos/runs.js')
const { getSystemDb } = await import('../../db/systemDb.js')
const { getBrainDb } = await import('../../db/brainDb.js')
const { connectorOfTool } = await import('../../rewind/year.js')

type EngineRewind = import('@rerun/contracts').EngineRewind

const app = createServer()
const YEAR = { from: '2026-01-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' }
let counter = 0

type Seed = { startedAt: string; finishedAt?: string; status?: string; triggerSource?: string; steps?: { ms: number | null; chars: number }[]; tools?: string[] }

async function seedRun(agentId: string, sessionId: string, seed: Seed): Promise<string> {
    const run = await startRun(agentId, sessionId)
    const { client } = await getSystemDb(agentId)
    await client.execute({
        sql: 'UPDATE runs SET status = ?, started_at = ?, finished_at = ?, trigger_source = ? WHERE id = ?',
        args: [seed.status ?? 'done', seed.startedAt, seed.finishedAt ?? seed.startedAt, seed.triggerSource ?? null, run.id],
    })
    for (const [index, step] of (seed.steps ?? []).entries()) {
        await client.execute({
            sql: 'INSERT INTO run_steps (id, run_id, agent_id, session_id, step_number, text_length, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            args: [`step-${++counter}`, run.id, agentId, sessionId, index, step.chars, step.ms, seed.startedAt],
        })
    }
    for (const tool of seed.tools ?? []) {
        await client.execute({
            sql: 'INSERT INTO tool_calls (id, run_id, agent_id, session_id, step_number, tool_name, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
            args: [`call-${++counter}`, run.id, agentId, sessionId, tool, seed.startedAt],
        })
    }
    return run.id
}

async function addAgent(id: string, services?: Record<string, unknown>) {
    await mkdir(agentDir(id), { recursive: true })
    await writeAgentConfig(id, agentConfigSchema.parse({ name: id }))
    if (!services) return
    await mkdir(resolve(workspaceDir(id), '.rerun'), { recursive: true })
    await writeFile(resolve(workspaceDir(id), '.rerun/services.json'), JSON.stringify({ services }))
}

async function rewind(query: Record<string, string> = YEAR) {
    const res = await app.request(`/rewind?${new URLSearchParams(query)}`)
    return { status: res.status, body: (await res.json()) as EngineRewind }
}

beforeAll(async () => {
    await addAgent('scout', { gmail: { mcpServers: ['gmail'] }, 'hubspot@a1b2c3': { composio: { serverName: 'hubspot_crm' } } })
    await addAgent('quill')
    await addAgent('idle')

    const scout = await createSession('scout', 'Enrich the leads')
    await seedRun('scout', scout.id, {
        startedAt: '2026-03-14T02:10:00.000Z',
        finishedAt: '2026-03-16T02:10:00.000Z',
        steps: [
            { ms: 60_000, chars: 600 },
            { ms: 120_000, chars: 1200 },
        ],
        tools: ['gmail_send', 'gmail_search', 'hubspot_crm_create_contact', 'web_fetch', 'mcp__rerun__browser_navigate', 'fs_read'],
    })
    await seedRun('scout', scout.id, { startedAt: '2026-03-14T02:40:00.000Z', finishedAt: '2026-03-14T02:50:00.000Z', steps: [{ ms: null, chars: 60 }] })
    await seedRun('scout', scout.id, { startedAt: '2026-06-01T09:00:00.000Z', finishedAt: '2026-06-03T09:00:00.000Z', status: 'error' })
    await seedRun('scout', scout.id, { startedAt: '2025-12-31T23:00:00.000Z', steps: [{ ms: 999_000_000, chars: 1 }] })
    await seedRun('scout', scout.id, { startedAt: '2026-04-01T10:00:00.000Z', triggerSource: 'delegate', steps: [{ ms: 5_000, chars: 40 }] })

    const asked = await createSession('quill', 'from scout', undefined, 'agent')
    await seedRun('quill', asked.id, { startedAt: '2026-03-14T10:05:00.000Z', steps: [{ ms: 30_000, chars: 300 }] })

    const { client } = await getSystemDb('scout')
    await client.execute({
        sql: "INSERT INTO memories (id, agent_id, path, content, kind, created_at, last_accessed_at, access_count) VALUES ('m1', 'scout', 'icp.md', 'Our ICP is   B2B SaaS', 'note', '2026-01-02T00:00:00.000Z', '2026-05-01T00:00:00.000Z', 42), ('m2', 'scout', 'old.md', 'Old', 'note', '2025-01-02T00:00:00.000Z', '2025-05-01T00:00:00.000Z', 99)",
    })
    const brain = await getBrainDb()
    await brain.execute({
        sql: "INSERT INTO brain_files (path, created_at) VALUES ('a.pdf', '2026-02-01T00:00:00.000Z'), ('b.pdf', '2026-09-01T00:00:00.000Z'), ('c.pdf', '2025-09-01T00:00:00.000Z')",
    })
})

describe('GET /rewind', () => {
    it('counts the runs of every coworker in the window, a sub-coworker\'s adopted runs as delegated work', async () => {
        const { status, body } = await rewind()
        expect(status).toBe(200)
        const byAgent = new Map(body.coworkers.map(coworker => [coworker.agentId, coworker]))
        expect(byAgent.get('scout')).toMatchObject({ runs: 4, delegatedRuns: 1 })
        expect(byAgent.get('quill')).toMatchObject({ runs: 1, delegatedRuns: 1 })
        expect(byAgent.has('idle')).toBe(false)
    })

    it('counts the time worked from the steps, and caps a run whose steps carry no time', async () => {
        const { body } = await rewind()
        const scout = body.coworkers.find(coworker => coworker.agentId === 'scout')!
        expect(scout.workMs).toBe(180_000 + 10 * 60_000 + 2 * 3600_000 + 5_000)
        expect(body.longestRun).toEqual({ agentId: 'scout', title: 'Enrich the leads', workMs: 10 * 60_000 })
    })

    it('counts runs by UTC hour', async () => {
        const { body } = await rewind()
        expect(body.hours).toEqual([
            { hour: '2026-03-14T02', runs: 2 },
            { hour: '2026-03-14T10', runs: 1 },
            { hour: '2026-04-01T10', runs: 1 },
            { hour: '2026-06-01T09', runs: 1 },
        ])
    })

    it('ties tool calls to their app, and counts the pages read', async () => {
        const { body } = await rewind()
        expect(body.apps).toEqual([
            { slug: 'gmail', calls: 2 },
            { slug: 'hubspot', calls: 1 },
        ])
        expect(body.pagesRead).toBe(2)
    })

    it('reads the text written, the files filed and the memory most recalled in the year', async () => {
        const { body } = await rewind()
        expect(body.textChars).toBe(600 + 1200 + 60 + 40 + 300)
        expect(body.filesWritten).toBe(2)
        expect(body.memory).toEqual({ agentId: 'scout', content: 'Our ICP is B2B SaaS', recalls: 42 })
        expect(body.firstRunAt).toBe('2025-12-31T23:00:00.000Z')
    })

    it('refuses a window that ends before it starts', async () => {
        const { status } = await rewind({ from: YEAR.to, to: YEAR.from })
        expect(status).toBe(400)
    })
})

describe('connectorOfTool', () => {
    it('gives the tool to the longest server name, never to the bridge', () => {
        expect(connectorOfTool('google_sheets_read', ['google', 'google_sheets'])).toBe('google_sheets')
        expect(connectorOfTool('mcp__gmail__send', ['gmail'])).toBe('gmail')
        expect(connectorOfTool('rerun_web_fetch', ['rerun'])).toBeNull()
    })
})
