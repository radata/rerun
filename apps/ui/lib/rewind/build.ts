import { getLocalParts, zonedWallTimeToInstant } from '@/lib/experts/schedule/window'
import { parseCoworkerLook, type CoworkerLook, type EngineRewind, type RewindYear } from '@rerun/contracts'

import { rewindPersona } from './persona'
import { REWIND_MIN_RUNS } from './period'

const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000
// About six characters to a word, space included, in the languages the coworkers write in.
const CHARS_PER_WORD = 6
// The title the engine gives a conversation nobody named.
const UNTITLED_SESSION = 'Untitled'

export type RewindAgent = { id: string; name: string; kind: string; engineAgentId: string | null; look: unknown }
export type RewindService = { slug: string; name: string; icon: string | null; category?: string | null }
export type RewindWorkspace = { name: string; createdAt: string; timezone: string }

// The year in the workspace's time zone, as the window the engine reads: from its first midnight to
// the next year's, or to now while the year is still running.
export function rewindWindow(year: number, timezone: string, now: Date = new Date()): { from: string; to: string } {
    const from = zonedWallTimeToInstant(year, 1, 1, 0, 0, timezone)
    const end = zonedWallTimeToInstant(year + 1, 1, 1, 0, 0, timezone)
    return { from: from.toISOString(), to: (now < end ? now : end).toISOString() }
}

const pad = (value: number) => String(value).padStart(2, '0')

// Runs per hour of the day and per day, moved from the engine's UTC hours into the workspace's zone.
function localHours(hours: EngineRewind['hours'], timezone: string): { hourly: number[]; busiestDay: RewindYear['busiestDay'] } {
    const hourly = Array.from({ length: 24 }, () => 0)
    const days = new Map<string, number>()
    for (const { hour, runs } of hours) {
        const local = getLocalParts(new Date(`${hour}:00:00.000Z`), timezone)
        hourly[local.hour] += runs
        const day = `${local.year}-${pad(local.month)}-${pad(local.day)}`
        days.set(day, (days.get(day) ?? 0) + runs)
    }
    let busiestDay = { date: '', runs: 0 }
    for (const [date, runs] of days) if (runs > busiestDay.runs) busiestDay = { date, runs }
    return { hourly, busiestDay }
}

// The engine's year of the workspace, told for its people: coworkers by name, apps by their name and
// logo, hours in the workspace's zone, and what kind of team it was. Null below the runs a story
// needs. A coworker deleted since still counts in the totals, without a place in the team. The
// memory only shows when it belongs to a coworker the viewer reaches.
export function buildRewindYear(input: {
    year: number
    engine: EngineRewind
    workspace: RewindWorkspace
    agents: RewindAgent[]
    services: RewindService[]
    reachable: (agentId: string) => boolean
}): RewindYear | null {
    const { year, engine, workspace } = input
    const runs = engine.coworkers.reduce((sum, coworker) => sum + coworker.runs, 0)
    if (runs < REWIND_MIN_RUNS) return null

    const byEngineId = new Map(input.agents.flatMap(agent => (agent.engineAgentId ? [[agent.engineAgentId, agent] as const] : [])))
    const nameOf = (engineAgentId: string) => byEngineId.get(engineAgentId)?.name ?? ''
    const services = new Map(input.services.map(service => [service.slug, service]))

    const coworkers = engine.coworkers
        .flatMap(coworker => {
            const agent = byEngineId.get(coworker.agentId)
            if (!agent || agent.kind !== 'coworker') return []
            const look: CoworkerLook | null = parseCoworkerLook(agent.look)
            return [{ id: agent.id, name: agent.name, runs: coworker.runs, hours: Math.round(coworker.workMs / HOUR_MS), look }]
        })
        .sort((a, b) => b.runs - a.runs)

    const apps = engine.apps.flatMap(app => {
        const service = services.get(app.slug)
        return service?.icon ? [{ slug: app.slug, name: service.name, logo: service.icon, calls: app.calls, category: service.category ?? null }] : []
    })

    const { hourly, busiestDay } = localHours(engine.hours, workspace.timezone)
    const longest = engine.longestRun
    const longestAgent = longest ? byEngineId.get(longest.agentId) : undefined
    // A conversation's title is the workspace's own words, like the memory: shown only to whoever reaches it.
    const longestTitleShown = longest !== null && longest.title !== UNTITLED_SESSION && longestAgent !== undefined && input.reachable(longestAgent.id)
    const memoryAgent = engine.memory ? byEngineId.get(engine.memory.agentId) : undefined
    const createdAt = new Date(workspace.createdAt)
    const startedOn = createdAt.getUTCFullYear() === year ? workspace.createdAt.slice(0, 10) : null

    return {
        year,
        workspaceName: workspace.name,
        startedOn,
        hoursWorked: Math.round(engine.coworkers.reduce((sum, coworker) => sum + coworker.workMs, 0) / HOUR_MS),
        runs,
        coworkers,
        hourly,
        busiestDay,
        longestRun: {
            title: longestTitleShown ? longest.title : '',
            coworker: longest ? nameOf(longest.agentId) : '',
            minutes: longest ? Math.round(longest.workMs / MINUTE_MS) : 0,
        },
        apps: apps.map(app => ({ slug: app.slug, name: app.name, logo: app.logo, calls: app.calls })),
        pagesRead: engine.pagesRead,
        wordsWritten: Math.round(engine.textChars / CHARS_PER_WORD),
        filesWritten: engine.filesWritten,
        memory:
            engine.memory && memoryAgent && input.reachable(memoryAgent.id)
                ? { content: engine.memory.content, recalls: engine.memory.recalls, coworker: memoryAgent.name }
                : null,
        persona: rewindPersona({
            hourly,
            runs,
            coworkers: coworkers.length,
            delegatedRuns: engine.coworkers.reduce((sum, coworker) => sum + coworker.delegatedRuns, 0),
            apps,
        }),
        topPercent: null,
    }
}
