import { existsSync } from 'node:fs'

import { parseServiceRegistryKey, type EngineRewind } from '@rerun/contracts'

import { getAgent } from '../agents/registry.js'
import { BRIDGE_SERVER_NAME } from '../agents/types.js'
import { brainDbPath } from '../config/paths.js'
import { getBrainDb } from '../db/brainDb.js'
import { DELEGATE_RUN_SOURCE } from '../db/repos/runs.js'
import { getSystemDb, systemDbExists } from '../db/systemDb.js'
import { readRegistry } from '../services/registry.js'
import { agentMcpServers, attachedVaultItems } from '../vault/runtime.js'

// A run whose steps carry no duration (an older run, a CLI provider) counts the time between its
// start and its end, but never more than this: a run left waiting for a person is not work.
const UNTIMED_RUN_CAP_MS = 2 * 3600_000
const MEMORY_MAX_CHARS = 280
const PAGE_TOOLS = new Set(['web_fetch', 'browser_navigate'])

// The runs of one coworker in the window, each with the time it worked. The runs of a sub-coworker
// it delegated to, moved into its base once the sub-coworker is gone, count as its own and as
// delegated work, like a run another coworker asked it for.
const YEAR_RUNS = `
    WITH yr AS (
        SELECT r.id, r.session_id, r.status, r.started_at,
               CASE WHEN s.source = 'agent' OR r.trigger_source = '${DELEGATE_RUN_SOURCE}' THEN 1 ELSE 0 END AS delegated,
               COALESCE(
                   NULLIF((SELECT SUM(st.duration_ms) FROM run_steps st WHERE st.run_id = r.id), 0),
                   MIN(MAX(ROUND((julianday(COALESCE(r.finished_at, r.started_at)) - julianday(r.started_at)) * 86400000), 0), ${UNTIMED_RUN_CAP_MS})
               ) AS work_ms
        FROM runs r LEFT JOIN sessions s ON s.id = r.session_id
        WHERE r.agent_id = ? AND r.started_at >= ? AND r.started_at < ?
    )`

type Window = { from: string; to: string }
type CoworkerYear = {
    coworker: EngineRewind['coworkers'][number]
    hours: Map<string, number>
    longest: { title: string; workMs: number } | null
    apps: Map<string, number>
    pagesRead: number
    textChars: number
    memory: { content: string; recalls: number } | null
    firstRunAt: string | null
}

// The longest server name wins: `google_sheets_read` belongs to `google_sheets`, not to `google`.
export function connectorOfTool(toolName: string, serverNames: string[]): string | null {
    let match: string | null = null
    for (const server of serverNames) {
        if (server === BRIDGE_SERVER_NAME) continue
        const owns = toolName.startsWith(`mcp__${server}__`) || toolName.startsWith(`${server}_`)
        if (owns && (!match || server.length > match.length)) match = server
    }
    return match
}

const builtinName = (toolName: string) => toolName.replace(`mcp__${BRIDGE_SERVER_NAME}__`, '')

// Every account of an app counts toward that app, whatever its registry key or server name, and
// whether the coworker installed it or a Vault item lends it.
async function appSlugsByServer(agentId: string): Promise<{ servers: string[]; slugs: Map<string, string> }> {
    const agent = await getAgent(agentId)
    const registry = await readRegistry(agentId)
    const slugs = new Map<string, string>()
    for (const [key, entry] of Object.entries(registry?.services ?? {})) {
        const { slug } = parseServiceRegistryKey(key)
        slugs.set(key, slug)
        if (!entry) continue
        const authTargets = [entry.oauth?.serverName, entry.managed?.serverName, entry.composio?.serverName, entry.app?.serverName]
        for (const name of [...(entry.mcpServers ?? []), ...authTargets]) {
            if (typeof name === 'string' && name) slugs.set(name, slug)
        }
    }
    for (const item of attachedVaultItems(agent)) {
        if (!item.config.slug) continue
        for (const server of item.config.mcpServers) slugs.set(server.name, item.config.slug)
    }
    const servers = [...new Set([...agentMcpServers(agent).map(server => server.name), ...slugs.keys()])]
    return { servers, slugs }
}

const numberOf = (value: unknown) => Number(value ?? 0)

async function readCoworkerYear(agentId: string, window: Window): Promise<CoworkerYear> {
    const { client } = await getSystemDb(agentId)
    const runArgs = [agentId, window.from, window.to]

    const [totals, hours, longest, text, tools, memory, first] = await Promise.all([
        client.execute({ sql: `${YEAR_RUNS} SELECT count(*) AS runs, COALESCE(SUM(work_ms), 0) AS work_ms, COALESCE(SUM(delegated), 0) AS delegated FROM yr`, args: runArgs }),
        client.execute({ sql: `${YEAR_RUNS} SELECT substr(started_at, 1, 13) AS hour, count(*) AS runs FROM yr GROUP BY hour`, args: runArgs }),
        client.execute({
            sql: `${YEAR_RUNS} SELECT yr.work_ms, s.title FROM yr LEFT JOIN sessions s ON s.id = yr.session_id WHERE yr.status = 'done' ORDER BY yr.work_ms DESC LIMIT 1`,
            args: runArgs,
        }),
        client.execute({
            sql: `${YEAR_RUNS} SELECT COALESCE(SUM(st.text_length), 0) AS chars FROM run_steps st JOIN yr ON yr.id = st.run_id`,
            args: runArgs,
        }),
        // Reached through the window's runs: `tool_calls` has no index on its time, and reading it
        // there would scan the whole table, JSON payloads included, while the engine waits.
        client.execute({ sql: `${YEAR_RUNS} SELECT tc.tool_name, count(*) AS calls FROM tool_calls tc JOIN yr ON yr.id = tc.run_id GROUP BY tc.tool_name`, args: runArgs }),
        client.execute({
            sql: 'SELECT content, access_count FROM memories WHERE agent_id = ? AND access_count > 0 AND last_accessed_at >= ? AND last_accessed_at < ? ORDER BY access_count DESC LIMIT 1',
            args: runArgs,
        }),
        client.execute({ sql: 'SELECT MIN(started_at) AS first FROM runs WHERE agent_id = ?', args: [agentId] }),
    ])

    const apps = new Map<string, number>()
    let pagesRead = 0
    const toolRows = tools.rows.map(row => ({ name: String(row.tool_name), calls: numberOf(row.calls) }))
    const { servers, slugs } = toolRows.length ? await appSlugsByServer(agentId) : { servers: [], slugs: new Map<string, string>() }
    for (const row of toolRows) {
        const server = connectorOfTool(row.name, servers)
        if (server) {
            const slug = slugs.get(server) ?? server
            apps.set(slug, (apps.get(slug) ?? 0) + row.calls)
        } else if (PAGE_TOOLS.has(builtinName(row.name))) pagesRead += row.calls
    }

    const total = totals.rows[0]
    const longestRow = longest.rows[0]
    const memoryRow = memory.rows[0]
    const content = memoryRow ? String(memoryRow.content).replace(/\s+/g, ' ').trim() : ''
    return {
        coworker: { agentId, runs: numberOf(total?.runs), workMs: numberOf(total?.work_ms), delegatedRuns: numberOf(total?.delegated) },
        hours: new Map(hours.rows.map(row => [String(row.hour), numberOf(row.runs)])),
        longest: longestRow ? { title: longestRow.title ? String(longestRow.title) : '', workMs: numberOf(longestRow.work_ms) } : null,
        apps,
        pagesRead,
        textChars: numberOf(text.rows[0]?.chars),
        memory: memoryRow ? { content: content.length > MEMORY_MAX_CHARS ? `${content.slice(0, MEMORY_MAX_CHARS)}…` : content, recalls: numberOf(memoryRow.access_count) } : null,
        firstRunAt: first.rows[0]?.first ? String(first.rows[0].first) : null,
    }
}

async function filesWritten(window: Window): Promise<number> {
    if (!existsSync(brainDbPath())) return 0
    const client = await getBrainDb()
    const result = await client.execute({ sql: 'SELECT count(*) AS files FROM brain_files WHERE created_at >= ? AND created_at < ?', args: [window.from, window.to] })
    return numberOf(result.rows[0]?.files)
}

// What every coworker of the machine did in the window, for the yearly Rewind of the workspace.
export async function readRewind(agentIds: string[], window: Window): Promise<EngineRewind> {
    const years = await Promise.all(agentIds.filter(systemDbExists).map(agentId => readCoworkerYear(agentId, window)))

    const hours = new Map<string, number>()
    const apps = new Map<string, number>()
    let longestRun: EngineRewind['longestRun'] = null
    let memory: EngineRewind['memory'] = null
    for (const year of years) {
        for (const [hour, runs] of year.hours) hours.set(hour, (hours.get(hour) ?? 0) + runs)
        for (const [slug, calls] of year.apps) apps.set(slug, (apps.get(slug) ?? 0) + calls)
        if (year.longest && (!longestRun || year.longest.workMs > longestRun.workMs)) longestRun = { agentId: year.coworker.agentId, ...year.longest }
        if (year.memory && (!memory || year.memory.recalls > memory.recalls)) memory = { agentId: year.coworker.agentId, ...year.memory }
    }
    const firstRuns = years.map(year => year.firstRunAt).filter(first => first !== null)

    return {
        from: window.from,
        to: window.to,
        coworkers: years.map(year => year.coworker).filter(coworker => coworker.runs > 0),
        hours: [...hours].sort(([a], [b]) => a.localeCompare(b)).map(([hour, runs]) => ({ hour, runs })),
        longestRun,
        apps: [...apps].sort(([, a], [, b]) => b - a).map(([slug, calls]) => ({ slug, calls })),
        pagesRead: years.reduce((sum, year) => sum + year.pagesRead, 0),
        textChars: years.reduce((sum, year) => sum + year.textChars, 0),
        filesWritten: await filesWritten(window),
        memory,
        firstRunAt: firstRuns.length ? firstRuns.sort()[0] : null,
    }
}
