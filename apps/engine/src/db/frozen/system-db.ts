import type { Client } from '@libsql/client'
import { dropVectorIndex } from './vector-index.js'

// The steps of the system.db ladder, frozen as they shipped: a file restored from an old archive must
// go through exactly what a file of that version went through then, whatever the rest of the engine
// has become. Append only: a new step adds its body at the end, nothing above it is ever edited, and
// nothing here imports a live module of the engine (`datadir/frozen-steps.test.ts`).

const SYSTEM_DDL = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT 'Untitled',
    status TEXT NOT NULL DEFAULT 'open',
    source TEXT NOT NULL DEFAULT 'dashboard',
    origin_agent_id TEXT,
    origin_session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_agent_idx ON sessions(agent_id);
CREATE INDEX IF NOT EXISTS sessions_origin_agent_idx ON sessions(origin_agent_id);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content_json TEXT NOT NULL,
    tool_calls_json TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_session_idx ON messages(session_id);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, message_id UNINDEXED);

CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    embedding F32_BLOB(1536),
    kind TEXT NOT NULL DEFAULT 'note',
    created_at TEXT NOT NULL,
    last_accessed_at TEXT,
    access_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS memories_agent_idx ON memories(agent_id);
CREATE INDEX IF NOT EXISTS memories_vec_idx ON memories(libsql_vector_idx(embedding));

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(content, memory_id UNINDEXED);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    step_count INTEGER NOT NULL DEFAULT 0,
    usage_json TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error TEXT
);
CREATE INDEX IF NOT EXISTS runs_agent_idx ON runs(agent_id);
CREATE INDEX IF NOT EXISTS runs_agent_started_idx ON runs(agent_id, started_at);
CREATE INDEX IF NOT EXISTS runs_session_started_idx ON runs(session_id, started_at);

CREATE TABLE IF NOT EXISTS run_steps (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    step_number INTEGER NOT NULL,
    provider TEXT,
    model TEXT,
    finish_reason TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cached_input_tokens INTEGER,
    reasoning_tokens INTEGER,
    total_tokens INTEGER,
    tool_call_count INTEGER NOT NULL DEFAULT 0,
    text_length INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_steps_run_idx ON run_steps(run_id);

CREATE TABLE IF NOT EXISTS tool_calls (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    step_number INTEGER NOT NULL,
    tool_call_id TEXT,
    tool_name TEXT NOT NULL,
    input_json TEXT,
    result_json TEXT,
    is_error INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tool_calls_run_idx ON tool_calls(run_id);
CREATE INDEX IF NOT EXISTS tool_calls_name_idx ON tool_calls(tool_name);

CREATE TABLE IF NOT EXISTS compaction_checkpoints (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    through_message_id TEXT NOT NULL,
    through_created_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS compaction_checkpoints_session_idx ON compaction_checkpoints(session_id);

CREATE TABLE IF NOT EXISTS skill_proposals (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    run_id TEXT,
    tool_call_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    slug TEXT,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    instructions_json TEXT NOT NULL,
    fingerprints_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'proposed',
    applied_slug TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT,
    connection_id TEXT,
    provider TEXT,
    model TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS skill_proposals_tool_call_idx ON skill_proposals(tool_call_id);
CREATE INDEX IF NOT EXISTS skill_proposals_session_idx ON skill_proposals(session_id);
CREATE INDEX IF NOT EXISTS skill_proposals_agent_idx ON skill_proposals(agent_id);
`

async function ensureSessionSourceColumn(client: Client): Promise<void> {
    const info = await client.execute("PRAGMA table_info('sessions')")
    const hasSource = info.rows.some(row => row.name === 'source')
    if (hasSource) return
    await client.execute("ALTER TABLE sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'dashboard'")
    await client.executeMultiple(`
        UPDATE sessions SET source = 'schedule' WHERE source = 'dashboard' AND title LIKE 'schedule: %';
        UPDATE sessions SET source = 'delegate' WHERE source = 'dashboard' AND title LIKE 'delegated: %';
        UPDATE sessions SET source = 'agent' WHERE source = 'dashboard' AND title LIKE 'from %';
    `)
}

async function ensureColumns(client: Client, table: string, columns: string[]): Promise<void> {
    const info = await client.execute(`PRAGMA table_info('${table}')`)
    const existing = new Set(info.rows.map(row => row.name))
    for (const column of columns) {
        const name = column.split(' ')[0]
        if (existing.has(name)) continue
        await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column}`)
    }
}

const RUN_TELEMETRY_COLUMNS = [
    'provider TEXT',
    'model TEXT',
    'trigger_source TEXT',
    'trigger_slug TEXT',
    'cost_micros INTEGER',
    'input_tokens INTEGER',
    'output_tokens INTEGER',
    'cached_input_tokens INTEGER',
    'reasoning_tokens INTEGER',
    'total_tokens INTEGER',
]

const MEMORY_DECAY_COLUMNS = ['last_accessed_at TEXT', 'access_count INTEGER NOT NULL DEFAULT 0']

// The pair the proposing conversation ran on, so the writing job bills the same subscription.
const SKILL_PROPOSAL_MODEL_COLUMNS = ['connection_id TEXT', 'provider TEXT', 'model TEXT']

const MESSAGE_AUTHOR_COLUMNS = ['author_id TEXT', 'author_name TEXT']

// Who sent a message in its author's name: the Chief of Staff answering a coworker's card for them.
const MESSAGE_AUTHOR_VIA_COLUMNS = ['author_via TEXT']

// What a step wrote into the prompt cache and what it cost: the two numbers that tell whether a
// turn reused the one before it, which the run row cannot say.
const RUN_STEP_CACHE_COST_COLUMNS = ['cache_write_tokens INTEGER', 'cost_micros INTEGER']

// Every paid data call indexed by the values it returned, so a table cell can be traced back to the
// call it came from. `fields_json` keeps the item's fields and the link to show for it. `system_meta`
// holds the one-off markers of the file, such as the end of the paid calls backfill.
const PAID_SOURCES_DDL = `
CREATE TABLE IF NOT EXISTS system_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paid_calls (
    call_id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    capability TEXT NOT NULL,
    served_by TEXT
);
CREATE TABLE IF NOT EXISTS paid_items (
    call_id TEXT NOT NULL,
    item INTEGER NOT NULL,
    fields_json TEXT NOT NULL,
    PRIMARY KEY (call_id, item)
);
CREATE TABLE IF NOT EXISTS paid_keys (
    key TEXT NOT NULL,
    call_id TEXT NOT NULL,
    item INTEGER NOT NULL,
    field TEXT NOT NULL,
    verdict TEXT,
    PRIMARY KEY (key, call_id, item, field)
);
`

// The jobs this coworker started on a linked computer: the conversation their end wakes, once.
const REMOTE_JOBS_DDL = `
CREATE TABLE IF NOT EXISTS remote_jobs (
    id TEXT PRIMARY KEY,
    computer_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    command TEXT NOT NULL,
    label TEXT,
    author TEXT,
    state TEXT NOT NULL,
    exit_code INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    woke_at TEXT
);
CREATE INDEX IF NOT EXISTS remote_jobs_session_idx ON remote_jobs(session_id);
`

// The people who wrote in this box's chats, kept in the foreman's own file: the hub names them on each
// message, and the Chief of Staff reads from here the hour of their day and when they last came by.
const MEMBERS_DDL = `
CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    name TEXT,
    timezone TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
`

// The audit log of the workspace, kept in the Chief of Staff's file like the members: who changed a
// role, approved an action, published a page, touched the Vault or a soul. Rows are only ever added.
const AUDIT_EVENTS_DDL = `
CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_kind TEXT NOT NULL,
    actor_id TEXT,
    actor_name TEXT,
    actor_email TEXT,
    target TEXT NOT NULL,
    before TEXT,
    after TEXT,
    box TEXT,
    source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_at_idx ON audit_events (at);
`

// The conversations whose run stopped on a spent subscription with no backup to take over: each
// carries on by itself at `resumes_at`, on the model and under the trigger it was paused with.
// `paused_since` is when the first of its pauses began, so a plan that never comes back ends it.
const LIMIT_RESUMES_DDL = `
CREATE TABLE IF NOT EXISTS limit_resumes (
    session_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    override_json TEXT,
    trigger_json TEXT NOT NULL,
    resumes_at TEXT NOT NULL,
    paused_since TEXT NOT NULL
);
`

// What each member asked the Chief of Staff to keep in every one of their conversations.
const MEMBER_INSTRUCTIONS_COLUMNS = ['instructions TEXT']

// What a check-in of the Chief of Staff made of its run, beside the run it was.
const RUN_CHECKIN_COLUMNS = ['checkin_json TEXT']

// Who started a run: a person, another coworker, a schedule, a webhook... `starter_id` is the
// person's or the calling coworker's id, or the slug of the schedule or webhook. Null on the runs
// from before this step, which the usage dashboard shows as not recorded.
const RUN_STARTER_COLUMNS = ['starter_kind TEXT', 'starter_id TEXT']

// What a script routine's run ended with: its exit code and the end of what it printed.
const RUN_SCRIPT_COLUMNS = ['exit_code INTEGER', 'script_output TEXT']

// The run of a script routine a job on a linked computer is: that run has no conversation to find it by.
const REMOTE_JOB_RUN_COLUMNS = ['run_id TEXT']

// The deliveries a trigger already took in, by the id its sender gives each one, so a redelivery
// starts no second run. One file per coworker, so the slug is enough to tell its triggers apart.
const TRIGGER_DELIVERIES_DDL = `
CREATE TABLE IF NOT EXISTS trigger_deliveries (
    trigger_slug TEXT NOT NULL,
    delivery_id TEXT NOT NULL,
    received_at TEXT NOT NULL,
    PRIMARY KEY (trigger_slug, delivery_id)
);
CREATE INDEX IF NOT EXISTS trigger_deliveries_received_idx ON trigger_deliveries(received_at);
`

// The conversation each key a trigger renders from its payload runs in (`acme/api#123`), across
// every trigger of the coworker. A row whose conversation is gone is written over by the next call.
const TRIGGER_CONVERSATIONS_DDL = `
CREATE TABLE IF NOT EXISTS trigger_conversations (
    conversation_key TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
`

export async function baseline(client: Client): Promise<void> {
    await client.executeMultiple(SYSTEM_DDL)
    await ensureSessionSourceColumn(client)
    await ensureColumns(client, 'runs', RUN_TELEMETRY_COLUMNS)
    await ensureColumns(client, 'memories', MEMORY_DECAY_COLUMNS)
    await ensureColumns(client, 'skill_proposals', SKILL_PROPOSAL_MODEL_COLUMNS)
}

export async function messageAuthor(client: Client): Promise<void> {
    await ensureColumns(client, 'messages', MESSAGE_AUTHOR_COLUMNS)
}

export async function stepCacheCost(client: Client): Promise<void> {
    await ensureColumns(client, 'run_steps', RUN_STEP_CACHE_COST_COLUMNS)
}

export async function paidSources(client: Client): Promise<void> {
    await client.executeMultiple(PAID_SOURCES_DDL)
}

export async function remoteJobs(client: Client): Promise<void> {
    await client.executeMultiple(REMOTE_JOBS_DDL)
}

export async function members(client: Client): Promise<void> {
    await client.executeMultiple(MEMBERS_DDL)
}

export async function runCheckin(client: Client): Promise<void> {
    await ensureColumns(client, 'runs', RUN_CHECKIN_COLUMNS)
}

export async function messageAuthorVia(client: Client): Promise<void> {
    await ensureColumns(client, 'messages', MESSAGE_AUTHOR_VIA_COLUMNS)
}

export async function runStarter(client: Client): Promise<void> {
    await ensureColumns(client, 'runs', RUN_STARTER_COLUMNS)
}

export async function scriptRunResult(client: Client): Promise<void> {
    await ensureColumns(client, 'runs', RUN_SCRIPT_COLUMNS)
    await ensureColumns(client, 'remote_jobs', REMOTE_JOB_RUN_COLUMNS)
}

export async function memberInstructions(client: Client): Promise<void> {
    await ensureColumns(client, 'members', MEMBER_INSTRUCTIONS_COLUMNS)
}

export function dropMemoryVectorIndex(client: Client): Promise<void> {
    return dropVectorIndex(client, 'memories_vec_idx')
}

export async function messageSessionTimeIndex(client: Client): Promise<void> {
    await client.execute('CREATE INDEX IF NOT EXISTS messages_session_time_idx ON messages(session_id, created_at)')
}

export async function auditEvents(client: Client): Promise<void> {
    await client.executeMultiple(AUDIT_EVENTS_DDL)
}

export async function triggerDeliveries(client: Client): Promise<void> {
    await client.executeMultiple(TRIGGER_DELIVERIES_DDL)
}

export async function limitResumes(client: Client): Promise<void> {
    await client.executeMultiple(LIMIT_RESUMES_DDL)
}

export async function triggerConversations(client: Client): Promise<void> {
    await client.executeMultiple(TRIGGER_CONVERSATIONS_DDL)
}

// What a run wrote into the prompt cache, beside what it read from it (`cached_input_tokens`): the
// usage dashboard reads runs, not their steps. A run from before this step finds it in the usage the
// SDK totalled, kept whole in `usage_json`.
export async function runCacheWrite(client: Client): Promise<void> {
    await ensureColumns(client, 'runs', ['cache_write_tokens INTEGER'])
    await client.execute(`
        UPDATE runs SET cache_write_tokens = json_extract(usage_json, '$.inputTokenDetails.cacheWriteTokens')
        WHERE cache_write_tokens IS NULL AND CASE WHEN json_valid(usage_json) THEN json_type(usage_json, '$.inputTokenDetails.cacheWriteTokens') IN ('integer', 'real') END
    `)
}
