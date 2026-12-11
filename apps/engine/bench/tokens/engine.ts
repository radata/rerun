// The engine of this checkout run in process, a fetch spy that keeps every model request with its
// usage, and the helpers that drive a coworker through turns. Imported first by every scenario.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { openrouterKey } from '../injection/openrouter-key.js'

export const OUT = resolve(process.env.TOKBENCH_OUT ?? resolve(import.meta.dirname, '../../../../.context/tokens-bench'))
mkdirSync(OUT, { recursive: true })
process.env.RERUN_DATA_DIR = process.env.RERUN_DATA_DIR ?? mkdtempSync(resolve(tmpdir(), 'tokens-bench-'))
process.env.RERUN_API_KEY = process.env.RERUN_API_KEY ?? ''
process.env.RERUN_LOG_LEVEL = process.env.RERUN_LOG_LEVEL ?? 'error'

export type Usage = Record<string, unknown>
export type Captured = { at: number; url: string; body: Record<string, unknown>; usage?: Usage; ms: number }
export const captured: Captured[] = []

const MODEL_URL = /openrouter\.ai\/api\/v1\/chat|api\.anthropic\.com\/v1\/messages|api\.openai\.com\/v1\/(chat|responses)/

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!MODEL_URL.test(url) || typeof init?.body !== 'string') return realFetch(input, init)
    const entry: Captured = { at: Date.now(), url, body: JSON.parse(init.body), ms: 0 }
    captured.push(entry)
    const res = await realFetch(input, init)
    if (!res.body) return res
    const [forEngine, forSpy] = res.body.tee()
    void (async () => {
        const text = await new Response(forSpy).text()
        for (const line of text.split('\n')) {
            const data = line.startsWith('data: ') ? line.slice(6) : line
            if (!data.includes('"usage"')) continue
            try {
                const parsed = JSON.parse(data) as { usage?: Usage }
                if (parsed.usage) entry.usage = parsed.usage
            } catch {}
        }
        entry.ms = Date.now() - entry.at
    })()
    return new Response(forEngine, { status: res.status, statusText: res.statusText, headers: res.headers })
}

const { migrate } = await import('../../src/db/migrate.js')
const { createServer } = await import('../../src/http/server.js')
const { agentConfigSchema } = await import('../../src/agents/types.js')
const { writeAgentConfig } = await import('../../src/agents/config-write.js')
export const { agentDir } = await import('../../src/config/paths.js')
export const { getRun } = await import('../../src/db/repos/runs.js')
const { parseJsonEventStream, uiMessageChunkSchema } = await import('ai')

await migrate()
export const app = createServer()
const json = { 'content-type': 'application/json' }

export type Provider = 'openrouter' | 'claude' | 'codex'
export const PROVIDER = (process.env.PROVIDER ?? 'openrouter') as Provider
export const MODEL = process.env.MODEL ?? { openrouter: 'anthropic/claude-haiku-5.5', claude: 'claude-sonnet-5-5', codex: 'gpt-5.6-terra' }[PROVIDER]
export const LABEL = process.env.LABEL ?? 'base'

async function createConnection(body: Record<string, unknown>): Promise<string> {
    const res = await app.request('/connections', { method: 'POST', headers: json, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(`connection ${String(body.provider)}: ${res.status} ${await res.text()}`)
    return ((await res.json()) as { id: string }).id
}

// A copy of the Mac's Codex sign-in without its refresh token, so the engine can never rotate it.
function codexKeys(): Record<string, string> {
    const auth = JSON.parse(readFileSync(`${process.env.HOME}/.codex/auth.json`, 'utf8')) as { tokens: { access_token: string; id_token: string; account_id: string } }
    const expiresAt = (JSON.parse(Buffer.from(auth.tokens.access_token.split('.')[1]!, 'base64url').toString()) as { exp: number }).exp * 1000
    return { CODEX_OAUTH_TOKEN: auth.tokens.access_token, CODEX_OAUTH_ID_TOKEN: auth.tokens.id_token, CODEX_OAUTH_ACCOUNT_ID: auth.tokens.account_id, CODEX_OAUTH_EXPIRES_AT: String(expiresAt) }
}

export async function connect(provider: Provider = PROVIDER, models: string[] = [MODEL]): Promise<string> {
    if (provider === 'openrouter') return createConnection({ name: 'OpenRouter', provider, models, keys: { OPENROUTER_API_KEY: openrouterKey() } })
    if (provider === 'claude') {
        const token = process.env.CLAUDE_CODE_OAUTH_TOKEN
        if (!token) throw new Error('CLAUDE_CODE_OAUTH_TOKEN missing (claude setup-token)')
        return createConnection({ name: 'Claude', provider, models, keys: { CLAUDE_CODE_OAUTH_TOKEN: token } })
    }
    return createConnection({ name: 'Codex', provider, models, keys: codexKeys() })
}

export async function makeAgent(id: string, config: Record<string, unknown> = {}, soul?: string): Promise<void> {
    await mkdir(agentDir(id), { recursive: true })
    await writeAgentConfig(id, agentConfigSchema.parse({ name: 'Scout', timezone: 'Europe/Paris', ...config }))
    if (soul) await writeFile(resolve(agentDir(id), 'SOUL.md'), soul)
}

export type Turn = { text: string; runId?: string; sessionId?: string; status?: string; steps?: number; requests: Captured[]; toolNames: string[]; compactions: number; context?: number; seconds: number }

export async function chat(agentId: string, message: string, connectionId: string, sessionId?: string): Promise<Turn> {
    const first = captured.length
    const started = Date.now()
    const res = await app.request(`/agents/${agentId}/chat`, { method: 'POST', headers: json, body: JSON.stringify({ message, connectionId, model: MODEL, ...(sessionId ? { sessionId } : {}) }) })
    const chunks: Record<string, unknown>[] = []
    if (res.body) {
        const reader = parseJsonEventStream({ stream: res.body, schema: uiMessageChunkSchema }).getReader()
        for (let next = await reader.read(); !next.done; next = await reader.read()) if (next.value.success) chunks.push(next.value.value as Record<string, unknown>)
    }
    const runId = res.headers.get('x-run-id') ?? undefined
    // The usage frames and the side calls (the curator) land after the stream closes.
    await new Promise(r => setTimeout(r, 1500))
    const run = runId ? await getRun(agentId, runId).catch(() => undefined) : undefined
    return {
        text: chunks.filter(c => c.type === 'text-delta').map(c => c.delta).join(''),
        runId,
        sessionId: res.headers.get('x-session-id') ?? sessionId,
        status: run?.status,
        steps: run?.stepCount,
        requests: captured.slice(first),
        toolNames: chunks.filter(c => c.type === 'tool-input-available').map(c => String(c.toolName)),
        // Every summary of the turn, Rerun's or the one the Claude CLI makes inside its own turn.
        compactions: chunks.filter(c => c.type === 'data-compaction' && (c.data as { status?: string })?.status === 'done').length,
        // How full the window was on the last call of the turn: on a CLI, the one figure that tells a resumed thread from a new one.
        context: run?.usageJson ? (JSON.parse(run.usageJson) as { context?: { usedTokens: number } }).context?.usedTokens : undefined,
        seconds: Math.round((Date.now() - started) / 1000),
    }
}

export async function waitForRun(agentId: string, runId: string, timeoutMs = 10 * 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        const run = await getRun(agentId, runId).catch(() => undefined)
        if (run && run.status !== 'running') break
        await new Promise(r => setTimeout(r, 2000))
    }
    await new Promise(r => setTimeout(r, 3000))
}

// One model call as the bench counts it. `cost` is what OpenRouter billed upstream; a subscription
// bills nothing per call, so its cost is computed from the tokens (`equivalentCost`).
export type Call = { prompt: number; read: number; write: number; out: number; cost: number; tools: number; msgs: number }

export function callOf(req: Captured): Call {
    const u = req.usage ?? {}
    const details = (u.prompt_tokens_details ?? {}) as Record<string, number>
    const upstream = ((u.cost_details ?? {}) as Record<string, number>).upstream_inference_cost
    return {
        prompt: Number(u.prompt_tokens ?? 0),
        read: details.cached_tokens ?? 0,
        write: details.cache_write_tokens ?? 0,
        out: Number(u.completion_tokens ?? 0),
        cost: upstream ?? Number(u.cost ?? 0),
        tools: ((req.body.tools as unknown[]) ?? []).length,
        msgs: ((req.body.messages as unknown[]) ?? []).length,
    }
}

// The steps the engine recorded, for the CLI providers whose requests the fetch spy never sees.
// Each step carries its input in full (cache reads and writes included).
export async function recordedCalls(agentId: string, runId: string | undefined): Promise<Call[]> {
    if (!runId) return []
    const res = await app.request(`/agents/${agentId}/runs/${runId}/steps`)
    const body = (await res.json()) as unknown
    const steps = (Array.isArray(body) ? body : ((body as { steps?: unknown[] }).steps ?? [])) as Record<string, number>[]
    return steps.map(s => ({ prompt: s.inputTokens ?? 0, read: s.cachedInputTokens ?? 0, write: s.cacheWriteTokens ?? 0, out: s.outputTokens ?? 0, cost: (s.costMicros ?? 0) / 1e6, tools: 0, msgs: 0 }))
}

// Per million tokens: input, cache read multiplier, cache write multiplier (1 h), output, and the
// prompt size past which Haiku 5.5 bills every token five times over.
const PRICES: Record<string, { input: number; read: number; write: number; output: number; tier?: number }> = {
    haiku: { input: 0.1, read: 0.1, write: 2, output: 0.5, tier: 100_000 },
    sonnet: { input: 2, read: 0.05, write: 2, output: 10 },
    opus: { input: 4, read: 0.05, write: 2, output: 20 },
    gpt: { input: 1.25, read: 0.1, write: 1, output: 10 },
}

function familyOf(model: string): keyof typeof PRICES {
    return (Object.keys(PRICES).find(family => model.includes(family)) ?? 'haiku') as keyof typeof PRICES
}

export function equivalentCost(call: Call, model = MODEL): number {
    const price = PRICES[familyOf(model)]!
    const above = price.tier !== undefined && call.prompt > price.tier ? 5 : 1
    const plain = Math.max(0, call.prompt - call.read - call.write)
    return ((plain + call.read * price.read + call.write * price.write) * price.input * above + call.out * price.output * above) / 1e6
}

export type Totals = { calls: number; prompt: number; read: number; write: number; uncached: number; out: number; billed: number; equivalent: number; maxPrompt: number; over100k: number }

export function totalsOf(calls: Call[], model = MODEL): Totals {
    const counted = calls.filter(c => c.prompt > 0)
    return {
        calls: counted.length,
        prompt: counted.reduce((s, c) => s + c.prompt, 0),
        read: counted.reduce((s, c) => s + c.read, 0),
        write: counted.reduce((s, c) => s + c.write, 0),
        uncached: counted.reduce((s, c) => s + Math.max(0, c.prompt - c.read - c.write), 0),
        out: counted.reduce((s, c) => s + c.out, 0),
        billed: Number(counted.reduce((s, c) => s + c.cost, 0).toFixed(5)),
        equivalent: Number(counted.reduce((s, c) => s + equivalentCost(c, model), 0).toFixed(5)),
        maxPrompt: Math.max(0, ...counted.map(c => c.prompt)),
        over100k: counted.filter(c => c.prompt > 100_000).length,
    }
}

export function save(name: string, data: unknown): string {
    const file = resolve(OUT, `${name}.json`)
    writeFileSync(file, JSON.stringify(data, null, 2))
    return file
}

export function runName(scenario: string): string {
    return `${scenario}-${PROVIDER}-${LABEL}-${new Date().toISOString().replace(/[:.]/g, '-')}`
}
