import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-sqlite-ladder-'))

const { describe, expect, it } = await import('vitest')
const { migrateSqlite, sqliteVersion } = await import('./ladder.js')
const { SYSTEM_DB_MIGRATIONS } = await import('./systemDb.js')
const { SHARED_DB_MIGRATIONS } = await import('./sharedDb.js')
const { BRAIN_DB_MIGRATIONS } = await import('./brainDb.js')
const { columns, freshFile, vectorIndexes, vectorLiteral } = await import('./__fixtures__/sqlite-files.js')

type Step = Parameters<typeof migrateSqlite>[1][number]

function recorder(log: number[], fail?: number): Step[] {
    return [1, 2, 3].map(version => ({
        version,
        id: `step-${version}`,
        up: async () => {
            if (version === fail) throw new Error(`step ${version} failed`)
            log.push(version)
        },
    }))
}

describe('migrateSqlite', () => {
    it('applies every step in order and records the last one', async () => {
        const client = freshFile('order')
        const log: number[] = []
        await migrateSqlite(client, recorder(log), 'order.db')
        expect(log).toEqual([1, 2, 3])
        expect(await sqliteVersion(client)).toBe(3)
    })

    it('only applies the steps a file has not seen', async () => {
        const client = freshFile('partial')
        await client.execute('PRAGMA user_version = 2')
        const log: number[] = []
        await migrateSqlite(client, recorder(log), 'partial.db')
        expect(log).toEqual([3])
    })

    it('stops at the last step that succeeded, and finishes on the next open', async () => {
        const client = freshFile('crash')
        const log: number[] = []
        await expect(migrateSqlite(client, recorder(log, 2), 'crash.db')).rejects.toThrow('step 2 failed')
        expect(await sqliteVersion(client)).toBe(1)

        await migrateSqlite(client, recorder(log), 'crash.db')
        expect(log).toEqual([1, 2, 3])
        expect(await sqliteVersion(client)).toBe(3)
    })

    it('leaves a file migrated by a newer engine untouched', async () => {
        const client = freshFile('newer')
        await client.execute('PRAGMA user_version = 9')
        const log: number[] = []
        await migrateSqlite(client, recorder(log), 'newer.db')
        expect(log).toEqual([])
        expect(await sqliteVersion(client)).toBe(9)
    })
})

// The registries are append-only: a shipped step is never removed nor renamed, because a file
// archived before it still needs it. Updating one of these snapshots is the change to look at twice.
describe('sqlite ladders', () => {
    it.each([
        ['system.db', SYSTEM_DB_MIGRATIONS],
        ['shared.db', SHARED_DB_MIGRATIONS],
        ['brain.db', BRAIN_DB_MIGRATIONS],
    ])('%s numbers its steps from 1 without gaps', (_name, steps) => {
        expect(steps.map(s => s.version)).toEqual(steps.map((_, i) => i + 1))
        expect(new Set(steps.map(s => s.id)).size).toBe(steps.length)
    })

    it('keeps every shipped step', () => {
        expect(SYSTEM_DB_MIGRATIONS.map(s => [s.version, s.id])).toMatchInlineSnapshot(`
          [
            [
              1,
              "baseline",
            ],
            [
              2,
              "message-author",
            ],
            [
              3,
              "step-cache-cost",
            ],
            [
              4,
              "paid-sources",
            ],
            [
              5,
              "remote-jobs",
            ],
            [
              6,
              "members",
            ],
            [
              7,
              "run-checkin",
            ],
            [
              8,
              "message-author-via",
            ],
            [
              9,
              "run-starter",
            ],
            [
              10,
              "script-run-result",
            ],
            [
              11,
              "member-instructions",
            ],
            [
              12,
              "drop-memory-vector-index",
            ],
            [
              13,
              "message-session-time-index",
            ],
            [
              14,
              "audit-events",
            ],
            [
              15,
              "trigger-deliveries",
            ],
            [
              16,
              "limit-resumes",
            ],
            [
              17,
              "trigger-conversations",
            ],
            [
              18,
              "run-cache-write",
            ],
          ]
        `)
        expect(SHARED_DB_MIGRATIONS.map(s => [s.version, s.id])).toMatchInlineSnapshot(`
          [
            [
              1,
              "baseline",
            ],
          ]
        `)
        expect(BRAIN_DB_MIGRATIONS.map(s => [s.version, s.id])).toMatchInlineSnapshot(`
          [
            [
              1,
              "baseline",
            ],
            [
              2,
              "proposal-headline",
            ],
            [
              3,
              "item-tags-and-box",
            ],
            [
              4,
              "drop-vector-index",
            ],
          ]
        `)
    })

    // Editing a shipped step changes what a fresh file gets and not what a file already past it has:
    // the two drift apart without an error. Pinning the schema each version produces catches it.
    it.each(SYSTEM_DB_MIGRATIONS.map(s => s.version))('system.db v%i produces the schema it shipped with', async version => {
        const client = freshFile(`schema-v${version}`)
        await migrateSqlite(
            client,
            SYSTEM_DB_MIGRATIONS.filter(s => s.version <= version),
            'schema.db'
        )
        const tables = await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts_%' AND name NOT LIKE '%_shadow' AND name NOT LIKE 'libsql_%' ORDER BY name")
        const schema: Record<string, string[]> = {}
        for (const row of tables.rows) schema[String(row.name)] = await columns(client, String(row.name))
        expect(schema).toMatchSnapshot()
    })
})

describe('brain.db v1 to v2', () => {
    it('adds the headline and the highlights of a proposal, and leaves the ones already waiting without them', async () => {
        const client = freshFile('v1-brain')
        await BRAIN_DB_MIGRATIONS[0].up(client)
        expect(await sqliteVersion(client)).toBe(0)
        expect(await columns(client, 'brain_proposals')).not.toContain('headline')
        await client.execute(
            "INSERT INTO brain_proposals (id, agent_id, agent_name, session_id, slug, mode, title, type, content, reason, sources_json, fingerprint, created_at) VALUES ('p1', 'a1', 'Sales', 's1', 'pricing', 'create', 'Pricing', 'offering', 'Starter is 49.', 'New', '[]', 'f1', '2026-01-01')"
        )

        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 2), 'v1-brain.db')
        await BRAIN_DB_MIGRATIONS[1].up(client)

        expect(await sqliteVersion(client)).toBe(2)
        expect(await columns(client, 'brain_proposals')).toEqual(expect.arrayContaining(['headline', 'highlights_json']))
        const waiting = await client.execute("SELECT title, headline, highlights_json FROM brain_proposals WHERE id = 'p1'")
        expect(waiting.rows[0]).toMatchObject({ title: 'Pricing', headline: null, highlights_json: null })
    })
})

describe('brain.db v2 to v3', () => {
    it('files pages and files, keeps the first author of a page written before, and replays', async () => {
        const client = freshFile('v2-brain')
        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 2), 'v2-brain.db')
        expect(await sqliteVersion(client)).toBe(2)
        await client.execute("INSERT INTO brain_pages (slug, title, type, hash, updated_at, updated_by) VALUES ('pricing', 'Pricing', 'offering', 'h2', '2026-02-01', 'user:alice')")
        await client.execute("INSERT INTO brain_pages (slug, title, type, hash, updated_at, updated_by) VALUES ('team', 'Team', 'team', 'h3', '2026-02-01', 'seed')")
        await client.execute("INSERT INTO brain_revisions (id, slug, title, content, hash, author, created_at) VALUES ('r1', 'pricing', 'Pricing', 'v1', 'h1', 'agent:scout', '2026-01-01')")
        await client.execute("INSERT INTO brain_revisions (id, slug, title, content, hash, author, created_at) VALUES ('r2', 'pricing', 'Pricing', 'v2', 'h2', 'user:alice', '2026-02-01')")

        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 3), 'v2-brain.db')
        await BRAIN_DB_MIGRATIONS[2].up(client)

        expect(await sqliteVersion(client)).toBe(3)
        expect(await columns(client, 'brain_pages')).toEqual(expect.arrayContaining(['tags_json', 'created_by', 'space_id']))
        expect(await columns(client, 'brain_proposals')).toEqual(expect.arrayContaining(['tags_json', 'space_id']))
        expect(await columns(client, 'brain_files')).toEqual(['path', 'tags_json', 'created_by', 'space_id', 'created_at'])
        expect(await columns(client, 'brain_agent_boxes')).toEqual(['agent_id', 'space_id'])
        const rows = await client.execute('SELECT slug, created_by, space_id, tags_json FROM brain_pages ORDER BY slug')
        expect(rows.rows.map(row => ({ ...row }))).toEqual([
            { slug: 'pricing', created_by: 'agent:scout', space_id: null, tags_json: null },
            { slug: 'team', created_by: 'seed', space_id: null, tags_json: null },
        ])
    })
})

describe('brain.db v3 to v4', () => {
    it('drops the vector index of the chunks, gives the room back, keeps the chunks and their embeddings, and replays', async () => {
        const file = resolve(process.env.RERUN_DATA_DIR!, 'v3-brain.db')
        const client = freshFile('v3-brain')
        await client.execute('PRAGMA journal_mode = WAL')
        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 3), 'v3-brain.db')
        for (let i = 0; i < 40; i++) {
            await client.execute(`INSERT INTO brain_chunks (id, slug, heading, ordinal, content, text_hash, embedding) VALUES ('c${i}', 'pricing', 'Pricing', ${i}, 'Starter is 49.', 'h${i}', vector32('${vectorLiteral(i)}'))`)
        }
        await client.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        expect(await vectorIndexes(client)).toContain('brain_chunks_vec_idx')
        const before = statSync(file).size

        await migrateSqlite(client, BRAIN_DB_MIGRATIONS, 'v3-brain.db')
        expect(await sqliteVersion(client)).toBe(4)
        await BRAIN_DB_MIGRATIONS[3].up(client)

        expect(await vectorIndexes(client)).toEqual([])
        expect(statSync(file).size).toBeLessThan(before / 4)
        const nearest = await client.execute(`SELECT id FROM brain_chunks ORDER BY vector_distance_cos(embedding, vector32('${vectorLiteral(7)}')) LIMIT 1`)
        expect(nearest.rows[0].id).toBe('c7')
        expect((await client.execute('SELECT count(*) AS n FROM brain_chunks')).rows[0].n).toBe(40)
    })
})

describe('shared.db v0 to v1', () => {
    it('adds who created each table, keeps the tables the coworkers already made, and replays without harm', async () => {
        const client = freshFile('v0-shared')
        await client.execute('CREATE TABLE leads (id INTEGER PRIMARY KEY, name TEXT)')
        await client.execute("INSERT INTO leads (name) VALUES ('Acme')")

        await migrateSqlite(client, SHARED_DB_MIGRATIONS, 'v0-shared.db')
        await SHARED_DB_MIGRATIONS[0].up(client)

        expect(await sqliteVersion(client)).toBe(1)
        expect(await columns(client, '_rerun_shared_tables')).toEqual(['table_name', 'created_by', 'created_at'])
        expect((await client.execute('SELECT count(*) AS n FROM _rerun_shared_tables')).rows[0].n).toBe(0)
        expect((await client.execute('SELECT name FROM leads')).rows.map(row => row.name)).toEqual(['Acme'])
    })
})

describe('brain.db v0 to v1', () => {
    it('creates the baseline over a file from before the ladder, keeps its pages, and replays without harm', async () => {
        const client = freshFile('v0-brain')
        await client.execute('CREATE TABLE brain_pages (slug TEXT PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)')
        await client.execute("INSERT INTO brain_pages VALUES ('pricing', 'Pricing', 'offering', 'h1', '2026-01-01', 'seed')")

        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 1), 'v0-brain.db')
        await BRAIN_DB_MIGRATIONS[0].up(client)

        expect(await sqliteVersion(client)).toBe(1)
        const tables = (await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'brain_%' AND name NOT LIKE '%_fts_%' ORDER BY name")).rows.map(r => String(r.name))
        expect(tables).toEqual(expect.arrayContaining(['brain_chunks', 'brain_chunks_fts', 'brain_links', 'brain_pages', 'brain_proposals', 'brain_revisions']))
        expect(await vectorIndexes(client)).toContain('brain_chunks_vec_idx')
        expect((await client.execute('SELECT slug FROM brain_pages')).rows.map(r => r.slug)).toEqual(['pricing'])
    })
})
