import { mkdirSync, existsSync } from 'node:fs'
import { createClient, type Client } from '@libsql/client'
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql'
import { agentDataDir, systemDbPath } from '../config/paths.js'
import { sessions, messages, runs, runSteps, toolCalls, compactionCheckpoints, skillProposals } from './schema.js'
import { latestVersion, migrateSqlite, type SqliteMigration } from './ladder.js'
import * as frozen from './frozen/system-db.js'
import { scheduleBackfillPaidSources } from '../paid-data/backfill.js'

const schema = { sessions, messages, runs, runSteps, toolCalls, compactionCheckpoints, skillProposals }

export type SystemDb = { client: Client; db: LibSQLDatabase<typeof schema> }

const pool = new Map<string, SystemDb>()
const opening = new Map<string, Promise<SystemDb>>()

// A schema change is a new step at the end, never an edit to a shipped one: see `db/ladder.ts`. Its body
// lives in `frozen/system-db.ts`.
export const SYSTEM_DB_MIGRATIONS: SqliteMigration[] = [
    { version: 1, id: 'baseline', up: frozen.baseline },
    { version: 2, id: 'message-author', up: frozen.messageAuthor },
    { version: 3, id: 'step-cache-cost', up: frozen.stepCacheCost },
    { version: 4, id: 'paid-sources', up: frozen.paidSources },
    { version: 5, id: 'remote-jobs', up: frozen.remoteJobs },
    { version: 6, id: 'members', up: frozen.members },
    { version: 7, id: 'run-checkin', up: frozen.runCheckin },
    { version: 8, id: 'message-author-via', up: frozen.messageAuthorVia },
    { version: 9, id: 'run-starter', up: frozen.runStarter },
    { version: 10, id: 'script-run-result', up: frozen.scriptRunResult },
    { version: 11, id: 'member-instructions', up: frozen.memberInstructions },
    {
        // Same reason as brain.db step 4: the vector index weighed about 40 times the memories it
        // indexed, and comparing the query with each embedding is exact and fast at this size. An
        // older engine opening the file afterwards recalls by keywords only.
        version: 12,
        id: 'drop-memory-vector-index',
        up: frozen.dropMemoryVectorIndex,
    },
    {
        // A conversation is read a page of turns at a time, backwards from its end: without the time
        // in the index, every page sorted all the messages of the conversation first.
        version: 13,
        id: 'message-session-time-index',
        up: frozen.messageSessionTimeIndex,
    },
    { version: 14, id: 'audit-events', up: frozen.auditEvents },
    { version: 15, id: 'trigger-deliveries', up: frozen.triggerDeliveries },
    { version: 16, id: 'limit-resumes', up: frozen.limitResumes },
    { version: 17, id: 'trigger-conversations', up: frozen.triggerConversations },
    { version: 18, id: 'run-cache-write', up: frozen.runCacheWrite },
]

export const SYSTEM_DB_VERSION = latestVersion(SYSTEM_DB_MIGRATIONS)

export async function migrateSystemDb(client: Client, file: string): Promise<void> {
    await migrateSqlite(client, SYSTEM_DB_MIGRATIONS, file)
}

async function open(id: string): Promise<SystemDb> {
    mkdirSync(agentDataDir(id), { recursive: true })
    const client = createClient({ url: `file:${systemDbPath(id)}` })
    await migrateSystemDb(client, systemDbPath(id))
    const entry: SystemDb = { client, db: drizzle(client, { schema }) }
    pool.set(id, entry)
    scheduleBackfillPaidSources(client, id)
    return entry
}

export async function getSystemDb(id: string): Promise<SystemDb> {
    const cached = pool.get(id)
    if (cached) return cached
    const inflight = opening.get(id)
    if (inflight) return inflight
    const promise = open(id).finally(() => opening.delete(id))
    opening.set(id, promise)
    return promise
}

export function systemDbExists(id: string): boolean {
    return existsSync(systemDbPath(id))
}

export function closeSystemDb(id: string): void {
    const entry = pool.get(id)
    if (!entry) return
    pool.delete(id)
    try {
        entry.client.close()
    } catch {}
}
