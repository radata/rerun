// Replays one conversation of `scenarios.ts` on one provider and writes every model call, the
// totals and the checks to the output folder. SCENARIO, PROVIDER, MODEL and LABEL pick the run.
import { resolve } from 'node:path'
import { agentDir, app, callOf, captured, chat, connect, LABEL, makeAgent, MODEL, PROVIDER, recordedCalls, runName, save, totalsOf, type Call } from './engine.js'
import { SCENARIOS } from './scenarios.js'

const SCENARIO = process.env.SCENARIO ?? 'research'
const spec = SCENARIOS[SCENARIO]
if (!spec) throw new Error(`unknown scenario ${SCENARIO}: ${Object.keys(SCENARIOS).join(', ')}`)

const { getAgent } = await import('../../src/agents/registry.js')
const { writeMemory } = await import('../../src/memory/store.js')
const { writeSkill } = await import('../../src/skills/loader.js')

const connectionId = await connect()
const pin = { connectionId, provider: PROVIDER, model: MODEL }
const agentId = `${SCENARIO}${Date.now().toString(36)}`
await makeAgent(agentId, { ...pin, ...(spec.setup?.mcpServers ? { mcpServers: spec.setup.mcpServers } : {}) }, spec.soul)
for (const skill of spec.setup?.skills ?? []) await writeSkill(agentId, skill.name, skill.description, skill.body)
if (spec.setup?.memories?.length) {
    const agent = await getAgent(agentId)
    for (const memory of spec.setup.memories) await writeMemory(agent, memory)
}
const callee = spec.setup?.callee
if (callee) await makeAgent(callee.id, { ...pin, name: callee.name }, callee.soul)

// The CLI providers run outside the fetch spy: their calls are read back from the steps the engine
// recorded, for every run of every coworker of the scenario, the callee's included.
async function cliCalls(): Promise<Call[]> {
    const calls: Call[] = []
    for (const id of [agentId, ...(callee ? [callee.id] : [])]) {
        const res = await app.request(`/agents/${id}/runs?limit=200`)
        const { runs } = (await res.json()) as { runs: { id: string }[] }
        for (const run of runs) calls.push(...(await recordedCalls(id, run.id)))
    }
    return calls
}

let sessionId: string | undefined
const turns: Record<string, unknown>[] = []
const checks: { turn: number; name: string; pass: boolean }[] = []
for (const [i, message] of spec.turns.entries()) {
    const turn = await chat(agentId, message, connectionId, sessionId)
    sessionId = turn.sessionId ?? sessionId
    const calls = PROVIDER === 'openrouter' ? turn.requests.map(callOf) : await recordedCalls(agentId, turn.runId)
    for (const check of spec.checks.filter(c => c.turn === i)) checks.push({ turn: i, name: check.name, pass: check.pass({ workspace: resolve(agentDir(agentId), 'workspace'), text: turn.text }) })
    turns.push({ i, message, status: turn.status, steps: turn.steps, tools: turn.toolNames, compactions: turn.compactions, context: turn.context, seconds: turn.seconds, text: turn.text, calls, totals: totalsOf(calls) })
    const t = totalsOf(calls)
    console.log(`[${SCENARIO}/${PROVIDER}/${LABEL}] turn ${i} ${turn.status} steps=${turn.steps} compactions=${turn.compactions} context=${turn.context ?? '-'} calls=${t.calls} max=${t.maxPrompt} uncached=${t.uncached} billed=$${t.billed} eq=$${t.equivalent} tools=${turn.toolNames.join(',')}`)
}

const calls = PROVIDER === 'openrouter' ? captured.map(callOf) : await cliCalls()
const totals = totalsOf(calls)
const passed = checks.filter(c => c.pass).length
const name = runName(SCENARIO)
const file = save(name, { scenario: SCENARIO, provider: PROVIDER, model: MODEL, label: LABEL, at: new Date().toISOString(), totals, checks, turns, calls })
// The requests themselves, with the usage the provider counted: what `calibration.ts` builds the
// fixture of the estimator's test from. Kept out of the run file, they weigh megabytes.
if (process.env.KEEP_BODIES) save(`bodies-${name}`, { model: MODEL, requests: captured.map(({ body, usage }) => ({ body, usage })) })
console.log(`[${SCENARIO}/${PROVIDER}/${LABEL}] TOTAL ${JSON.stringify(totals)} checks ${passed}/${checks.length}`)
for (const check of checks.filter(c => !c.pass)) console.log(`  FAILED turn ${check.turn}: ${check.name}`)
console.log(file)
process.exit(0)
