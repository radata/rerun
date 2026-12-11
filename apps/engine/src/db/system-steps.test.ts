import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-system-steps-'))

const { describe, expect, it } = await import('vitest')
const { mkdir, writeFile } = await import('node:fs/promises')
const { workspaceDir } = await import('../config/paths.js')
const { migrateSqlite, sqliteVersion } = await import('./ladder.js')
const { SYSTEM_DB_MIGRATIONS, SYSTEM_DB_VERSION, migrateSystemDb } = await import('./systemDb.js')
const { backfillPaidSources } = await import('../paid-data/backfill.js')
const { columns, freshFile, vectorIndexes, vectorLiteral } = await import('./__fixtures__/sqlite-files.js')

describe('system.db from before the ladder', () => {
    it('catches up a file missing every column added since it was created', async () => {
        const client = freshFile('v0-system')
        await SYSTEM_DB_MIGRATIONS[0].up(client)
        await client.executeMultiple(`
            ALTER TABLE sessions DROP COLUMN source;
            ALTER TABLE runs DROP COLUMN cost_micros;
            ALTER TABLE memories DROP COLUMN access_count;
            ALTER TABLE skill_proposals DROP COLUMN connection_id;
            PRAGMA user_version = 0;
        `)
        await client.execute("INSERT INTO sessions (id, agent_id, title, created_at, updated_at) VALUES ('s1', 'a1', 'schedule: daily digest', '2026-01-01', '2026-01-01')")

        await migrateSystemDb(client, 'v0-system.db')

        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect(await columns(client, 'runs')).toContain('cost_micros')
        expect(await columns(client, 'memories')).toContain('access_count')
        expect(await columns(client, 'skill_proposals')).toContain('connection_id')
        const session = await client.execute("SELECT source FROM sessions WHERE id = 's1'")
        expect(session.rows[0].source).toBe('schedule')
    })
})

describe('system.db v1 to v2', () => {
    it('adds the author of a message and leaves the messages already there unsigned', async () => {
        const client = freshFile('v1-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 1), 'v1-system.db')
        expect(await columns(client, 'messages')).not.toContain('author_id')
        await client.execute("INSERT INTO messages (id, session_id, role, content_json, created_at) VALUES ('m1', 's1', 'user', '\"hello\"', '2026-01-01')")

        await migrateSystemDb(client, 'v1-system.db')
        await SYSTEM_DB_MIGRATIONS[1].up(client)

        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect(await columns(client, 'messages')).toEqual(expect.arrayContaining(['author_id', 'author_name']))
        const message = await client.execute("SELECT content_json, author_id, author_name FROM messages WHERE id = 'm1'")
        expect(message.rows[0]).toMatchObject({ content_json: '"hello"', author_id: null, author_name: null })
    })
})

describe('system.db v2 to v3', () => {
    it('adds the cache writes and the cost of a step, and leaves the steps already recorded without them', async () => {
        const client = freshFile('v2-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 2), 'v2-system.db')
        expect(await columns(client, 'run_steps')).not.toContain('cache_write_tokens')
        await client.execute("INSERT INTO run_steps (id, run_id, agent_id, session_id, step_number, input_tokens, created_at) VALUES ('st1', 'r1', 'a1', 's1', 1, 38000, '2026-01-01')")

        await migrateSystemDb(client, 'v2-system.db')
        await SYSTEM_DB_MIGRATIONS[2].up(client)

        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect(await columns(client, 'run_steps')).toEqual(expect.arrayContaining(['cache_write_tokens', 'cost_micros']))
        const step = await client.execute("SELECT input_tokens, cache_write_tokens, cost_micros FROM run_steps WHERE id = 'st1'")
        expect(step.rows[0]).toMatchObject({ input_tokens: 38000, cache_write_tokens: null, cost_micros: null })
    })
})

describe('system.db v3 to v4', () => {
    const toolCall = (id: string, toolName: string, input: unknown, result: unknown, createdAt: string) => ({
        sql: "INSERT INTO tool_calls (id, run_id, agent_id, session_id, step_number, tool_call_id, tool_name, input_json, result_json, created_at) VALUES (?, 'r1', 'scout', 's1', 1, ?, ?, ?, ?, ?)",
        args: [id, `call-${id}`, toolName, JSON.stringify(input), JSON.stringify(result), createdAt],
    })

    it('creates the index, then a first backfill reads the paid calls already made from their result or from the answer saved in the workspace', async () => {
        const client = freshFile('v3-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 3), 'v3-system.db')
        const saved = '.rerun/paid-data/google.serp.maps-2026-10-20-treg-1.json'
        const workspace = workspaceDir('scout')
        await mkdir(resolve(workspace, '.rerun/paid-data'), { recursive: true })
        await writeFile(resolve(workspace, saved), JSON.stringify({ capability: 'google.serp.maps', output: { places: [{ title: 'Boulangerie Dupont', website: 'https://boulangerie-dupont.fr' }] } }))
        await client.batch([
            toolCall('1', 'mcp__rerun__paid_data', { capability: 'people.email.find', params: { full_name: 'Jane Doe' } }, { type: 'json', value: { status: 'found', servedBy: 'hunter', result: { output: { email: 'jane@acme.com' }, verification: { verdict: 'valid' } } } }, '2026-10-20T09:00:00.000Z'),
            toolCall('2', 'paid_data', { capability: 'google.serp.maps', params: { q: 'boulangerie' } }, { saved, status: 'found', outline: { output: {} } }, '2026-10-20T10:00:00.000Z'),
            toolCall('3', 'paid_data', { capability: 'people.email.find', params: { full_name: 'John Roe' } }, { status: 'nothing_found', result: { output: { email: null } } }, '2026-10-20T11:00:00.000Z'),
            toolCall('4', 'shell_exec', { command: 'echo hi@acme.com' }, { stdout: 'hi@acme.com' }, '2026-10-20T12:00:00.000Z'),
        ])

        await migrateSystemDb(client, 'v3-system.db')
        await SYSTEM_DB_MIGRATIONS[3].up(client)
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect((await client.execute('SELECT count(*) AS n FROM paid_calls')).rows[0].n).toBe(0)

        await backfillPaidSources(client)
        const marker = await client.execute("SELECT value FROM system_meta WHERE key = 'paid_backfill'")
        expect(marker.rows).toHaveLength(1)

        // A second pass finds the marker and reads nothing: a call written since would stay out of it.
        await client.execute("DELETE FROM paid_keys WHERE key = 'n:boulangerie dupont'")
        await backfillPaidSources(client)
        expect((await client.execute("SELECT count(*) AS n FROM paid_keys WHERE key = 'n:boulangerie dupont'")).rows[0].n).toBe(0)
        await client.execute("INSERT INTO paid_keys (key, call_id, item, field) VALUES ('n:boulangerie dupont', 'call-2', 0, 'title')")
        const calls = await client.execute('SELECT call_id, capability, served_by FROM paid_calls ORDER BY call_id')
        expect(calls.rows.map(row => ({ ...row }))).toEqual([
            { call_id: 'call-1', capability: 'people.email.find', served_by: 'hunter' },
            { call_id: 'call-2', capability: 'google.serp.maps', served_by: null },
        ])
        const keys = await client.execute('SELECT key, call_id, verdict FROM paid_keys ORDER BY key')
        expect(keys.rows.map(row => ({ ...row }))).toEqual([
            { key: 'd:boulangerie-dupont.fr', call_id: 'call-2', verdict: null },
            { key: 'e:jane@acme.com', call_id: 'call-1', verdict: 'valid' },
            { key: 'n:boulangerie dupont', call_id: 'call-2', verdict: null },
        ])
    })
})

describe('system.db v4 to v5', () => {
    it('adds the jobs started on linked computers, keeps the paid sources, and replays without harm', async () => {
        const client = freshFile('v4-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 4), 'v4-system.db')
        await client.execute("INSERT INTO paid_calls (call_id, at, capability, served_by) VALUES ('call-1', '2026-11-01T00:00:00.000Z', 'people.email.find', 'hunter')")
        await migrateSystemDb(client, 'v4-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[4].up(client)
        await client.execute("INSERT INTO remote_jobs (id, computer_id, session_id, command, state, started_at) VALUES ('j1', 'c1', 's1', 'ffmpeg', 'running', '2026-11-17T00:00:00.000Z')")
        expect((await client.execute('SELECT id, woke_at FROM remote_jobs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'j1', woke_at: null }])
        expect((await client.execute('SELECT count(*) AS n FROM paid_calls')).rows[0].n).toBe(1)
    })
})

describe('system.db v5 to v6', () => {
    it('adds the members of the box, keeps the jobs already there, and replays without harm', async () => {
        const client = freshFile('v5-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 5), 'v5-system.db')
        await client.execute("INSERT INTO remote_jobs (id, computer_id, session_id, command, state, started_at) VALUES ('j1', 'c1', 's1', 'ffmpeg', 'running', '2026-11-17T00:00:00.000Z')")
        await migrateSystemDb(client, 'v5-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[5].up(client)
        await client.execute("INSERT INTO members (id, timezone, first_seen_at, last_seen_at) VALUES ('u1', 'Europe/Paris', '2026-11-19T00:00:00.000Z', '2026-11-19T00:00:00.000Z')")
        expect(await columns(client, 'members')).toEqual(['id', 'name', 'timezone', 'first_seen_at', 'last_seen_at', 'instructions'])
        expect((await client.execute('SELECT count(*) AS n FROM remote_jobs')).rows[0].n).toBe(1)
    })
})

describe('system.db v6 to v7', () => {
    it('adds the check-in log of a run, leaves the runs already there without one, and replays without harm', async () => {
        const client = freshFile('v6-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 6), 'v6-system.db')
        await client.execute("INSERT INTO runs (id, agent_id, session_id, status, started_at) VALUES ('r1', 'foreman', 's1', 'done', '2026-11-18T00:00:00.000Z')")
        await migrateSystemDb(client, 'v6-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[6].up(client)
        expect((await client.execute('SELECT id, checkin_json FROM runs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'r1', checkin_json: null }])
    })
})

describe('system.db v7 to v8', () => {
    it('adds who sent a message for its author, leaves the messages already there sent by their author, and replays without harm', async () => {
        const client = freshFile('v7-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 7), 'v7-system.db')
        expect(await columns(client, 'messages')).not.toContain('author_via')
        await client.execute("INSERT INTO messages (id, session_id, role, content_json, created_at, author_id, author_name) VALUES ('m1', 's1', 'user', '\"yes\"', '2026-11-20', 'u1', 'Ada')")
        await migrateSystemDb(client, 'v7-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[7].up(client)
        expect((await client.execute('SELECT author_id, author_via FROM messages')).rows.map(row => ({ ...row }))).toEqual([{ author_id: 'u1', author_via: null }])
    })
})

describe('system.db v8 to v9', () => {
    it('adds who started a run, leaves the runs already there not recorded, and replays without harm', async () => {
        const client = freshFile('v8-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 8), 'v8-system.db')
        expect(await columns(client, 'runs')).not.toContain('starter_kind')
        await client.execute("INSERT INTO runs (id, agent_id, session_id, status, started_at) VALUES ('r1', 'a1', 's1', 'done', '2026-11-25T00:00:00.000Z')")
        await migrateSystemDb(client, 'v8-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[8].up(client)
        expect((await client.execute('SELECT id, starter_kind, starter_id FROM runs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'r1', starter_kind: null, starter_id: null }])
    })
})

describe('system.db v9 to v10', () => {
    it('adds the exit code and the output of a script run and the run of a job, leaves the runs already there without them, and replays without harm', async () => {
        const client = freshFile('v9-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 9), 'v9-system.db')
        expect(await columns(client, 'runs')).not.toContain('exit_code')
        expect(await columns(client, 'remote_jobs')).not.toContain('run_id')
        await client.execute("INSERT INTO runs (id, agent_id, session_id, status, started_at) VALUES ('r1', 'a1', 's1', 'done', '2026-11-26T00:00:00.000Z')")
        await migrateSystemDb(client, 'v9-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[9].up(client)
        expect((await client.execute('SELECT id, exit_code, script_output FROM runs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'r1', exit_code: null, script_output: null }])
        expect(await columns(client, 'remote_jobs')).toContain('run_id')
    })
})

describe('system.db v10 to v11', () => {
    it('adds the instructions of a member, leaves the members already there without them, and replays without harm', async () => {
        const client = freshFile('v10-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 10), 'v10-system.db')
        expect(await columns(client, 'members')).not.toContain('instructions')
        await client.execute("INSERT INTO members (id, name, first_seen_at, last_seen_at) VALUES ('u1', 'Ana', '2026-11-26T00:00:00.000Z', '2026-11-26T00:00:00.000Z')")
        await migrateSystemDb(client, 'v10-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[10].up(client)
        expect((await client.execute('SELECT id, name, instructions FROM members')).rows.map(row => ({ ...row }))).toEqual([{ id: 'u1', name: 'Ana', instructions: null }])
    })
})

describe('system.db v11 to v12', () => {
    it('drops the vector index of the memories, keeps them and their embeddings, and replays without harm', async () => {
        const client = freshFile('v11-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 11), 'v11-system.db')
        await client.execute(`INSERT INTO memories (id, agent_id, path, content, embedding, created_at) VALUES ('m1', 'a1', 'memory/m1.md', 'Invoices go out on the 5th.', vector32('${vectorLiteral(0)}'), '2026-11-30')`)
        expect(await vectorIndexes(client)).toContain('memories_vec_idx')

        await migrateSystemDb(client, 'v11-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[11].up(client)

        expect(await vectorIndexes(client)).toEqual([])
        const kept = await client.execute(`SELECT id, vector_distance_cos(embedding, vector32('${vectorLiteral(0)}')) AS dist FROM memories`)
        expect(kept.rows).toHaveLength(1)
        expect(kept.rows[0].id).toBe('m1')
        expect(Number(kept.rows[0].dist)).toBeCloseTo(0)
    })
})

describe('system.db v12 to v13', () => {
    it('indexes the messages by conversation and time, keeps them, and replays without harm', async () => {
        const client = freshFile('v12-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 12), 'v12-system.db')
        await client.execute("INSERT INTO messages (id, session_id, role, content_json, created_at) VALUES ('m1', 's1', 'user', '\"hello\"', '2026-12-03')")
        const indexes = async () => (await client.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages' ORDER BY name")).rows.map(r => String(r.name))
        expect(await indexes()).not.toContain('messages_session_time_idx')

        await migrateSystemDb(client, 'v12-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[12].up(client)

        expect(await indexes()).toEqual(expect.arrayContaining(['messages_session_idx', 'messages_session_time_idx']))
        expect((await client.execute('SELECT id FROM messages')).rows.map(r => r.id)).toEqual(['m1'])
        const plan = await client.execute("EXPLAIN QUERY PLAN SELECT id FROM messages WHERE session_id = 's1' ORDER BY created_at DESC LIMIT 30")
        expect(plan.rows.map(r => String(r.detail)).join(' ')).toContain('messages_session_time_idx')
    })
})

describe('system.db v13 to v14', () => {
    it('adds the audit log of the workspace, keeps the members already there, and replays without harm', async () => {
        const client = freshFile('v13-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 13), 'v13-system.db')
        await client.execute("INSERT INTO members (id, name, first_seen_at, last_seen_at) VALUES ('u1', 'Ana', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')")
        await migrateSystemDb(client, 'v13-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await client.execute("INSERT INTO audit_events (id, at, action, actor_kind, actor_id, actor_name, actor_email, target, source) VALUES ('e1', '2026-12-03T00:00:00.000Z', 'roleChanged', 'member', 'u1', 'Ana', 'ana@acme.com', 'Ben', 'app')")
        await SYSTEM_DB_MIGRATIONS[13].up(client)
        expect(await columns(client, 'audit_events')).toEqual(['id', 'at', 'action', 'actor_kind', 'actor_id', 'actor_name', 'actor_email', 'target', 'before', 'after', 'box', 'source'])
        expect((await client.execute('SELECT count(*) AS n FROM audit_events')).rows[0].n).toBe(1)
        expect((await client.execute('SELECT count(*) AS n FROM members')).rows[0].n).toBe(1)
    })
})

describe('system.db v14 to v15', () => {
    it('adds the deliveries of the triggers, keeps the audit log, and replays without harm', async () => {
        const client = freshFile('v14-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 14), 'v14-system.db')
        expect(await sqliteVersion(client)).toBe(14)
        await client.execute("INSERT INTO audit_events (id, at, action, actor_kind, target, source) VALUES ('e1', '2026-12-03T00:00:00.000Z', 'roleChanged', 'rerun', 'Ben', 'app')")
        await migrateSystemDb(client, 'v14-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await client.execute("INSERT INTO trigger_deliveries (trigger_slug, delivery_id, received_at) VALUES ('subscribr', 'del_1', '2026-12-04T00:00:00.000Z')")
        await SYSTEM_DB_MIGRATIONS[14].up(client)
        expect(await columns(client, 'trigger_deliveries')).toEqual(['trigger_slug', 'delivery_id', 'received_at'])
        expect((await client.execute('SELECT count(*) AS n FROM trigger_deliveries')).rows[0].n).toBe(1)
        expect((await client.execute('SELECT count(*) AS n FROM audit_events')).rows[0].n).toBe(1)
    })
})

describe('system.db v15 to v16', () => {
    it('adds the paused conversations, keeps the runs already there, and replays without harm', async () => {
        const client = freshFile('v15-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 15), 'v15-system.db')
        await client.execute("INSERT INTO runs (id, agent_id, session_id, status, started_at) VALUES ('r1', 'a1', 's1', 'error', '2026-12-04T00:00:00.000Z')")
        await migrateSystemDb(client, 'v15-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await client.execute("INSERT INTO limit_resumes (session_id, run_id, connection_id, trigger_json, resumes_at, paused_since) VALUES ('s1', 'r1', 'c1', '{\"source\":\"chat\"}', '2026-12-04T05:00:00.000Z', '2026-12-04T00:00:00.000Z')")
        await SYSTEM_DB_MIGRATIONS[15].up(client)
        expect(await columns(client, 'limit_resumes')).toEqual(['session_id', 'run_id', 'connection_id', 'override_json', 'trigger_json', 'resumes_at', 'paused_since'])
        expect((await client.execute('SELECT count(*) AS n FROM limit_resumes')).rows[0].n).toBe(1)
        expect((await client.execute('SELECT count(*) AS n FROM runs')).rows[0].n).toBe(1)
    })
})

describe('system.db v16 to v17', () => {
    it('adds the conversations of the trigger keys, keeps the paused ones, and replays without harm', async () => {
        const client = freshFile('v16-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 16), 'v16-system.db')
        await client.execute("INSERT INTO limit_resumes (session_id, run_id, connection_id, trigger_json, resumes_at, paused_since) VALUES ('s1', 'r1', 'c1', '{\"source\":\"chat\"}', '2026-12-04T05:00:00.000Z', '2026-12-04T00:00:00.000Z')")
        await migrateSystemDb(client, 'v16-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await client.execute("INSERT INTO trigger_conversations (conversation_key, session_id, created_at) VALUES ('acme/api#123', 's2', '2026-12-09T00:00:00.000Z')")
        await SYSTEM_DB_MIGRATIONS[16].up(client)
        expect(await columns(client, 'trigger_conversations')).toEqual(['conversation_key', 'session_id', 'created_at'])
        expect((await client.execute('SELECT count(*) AS n FROM trigger_conversations')).rows[0].n).toBe(1)
        expect((await client.execute('SELECT count(*) AS n FROM limit_resumes')).rows[0].n).toBe(1)
    })
})

describe('system.db v17 to v18', () => {
    it('adds the cache writes of a run, reads those of the runs already there from their usage, and replays without harm', async () => {
        const client = freshFile('v17-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 17), 'v17-system.db')
        expect(await columns(client, 'runs')).not.toContain('cache_write_tokens')
        const usage = (cacheWriteTokens?: number) => JSON.stringify({ inputTokens: 5000, cachedInputTokens: 4200, inputTokenDetails: { cacheReadTokens: 4200, cacheWriteTokens } })
        await client.execute({
            sql: `INSERT INTO runs (id, agent_id, session_id, status, started_at, usage_json) VALUES
                  ('r1', 'a1', 's1', 'done', '2026-12-08T00:00:00.000Z', ?),
                  ('r2', 'a1', 's1', 'done', '2026-12-08T00:01:00.000Z', ?),
                  ('r3', 'a1', 's1', 'running', '2026-12-08T00:02:00.000Z', NULL),
                  ('r4', 'a1', 's1', 'done', '2026-12-08T00:03:00.000Z', 'not json')`,
            args: [usage(800), usage()],
        })
        await migrateSystemDb(client, 'v17-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[17].up(client)
        expect((await client.execute('SELECT id, cache_write_tokens FROM runs ORDER BY id')).rows.map(row => ({ ...row }))).toEqual([
            { id: 'r1', cache_write_tokens: 800 },
            { id: 'r2', cache_write_tokens: null },
            { id: 'r3', cache_write_tokens: null },
            { id: 'r4', cache_write_tokens: null },
        ])
    })
})
