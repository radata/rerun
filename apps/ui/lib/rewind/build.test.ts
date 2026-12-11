import type { EngineRewind } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'

import { buildRewindYear, rewindWindow, type RewindAgent } from './build'
import { rewindPersona } from './persona'

const agents: RewindAgent[] = [
    { id: 'hub-scout', name: 'Scout', kind: 'coworker', engineAgentId: 'scout', look: null },
    { id: 'hub-quill', name: 'Quill', kind: 'coworker', engineAgentId: 'quill', look: null },
    { id: 'hub-cos', name: 'Chief of Staff', kind: 'foreman', engineAgentId: 'foreman', look: null },
]

const engine: EngineRewind = {
    from: '2025-12-31T23:00:00.000Z',
    to: '2026-12-31T23:00:00.000Z',
    coworkers: [
        { agentId: 'quill', runs: 10, workMs: 2 * 3_600_000, delegatedRuns: 0 },
        { agentId: 'scout', runs: 30, workMs: 10 * 3_600_000, delegatedRuns: 0 },
        { agentId: 'foreman', runs: 5, workMs: 3_600_000, delegatedRuns: 0 },
        { agentId: 'gone', runs: 5, workMs: 3_600_000, delegatedRuns: 0 },
    ],
    hours: [
        { hour: '2026-03-14T08', runs: 30 },
        { hour: '2026-03-14T23', runs: 10 },
        { hour: '2026-03-15T12', runs: 10 },
    ],
    longestRun: { agentId: 'scout', title: 'Enrich the leads', workMs: 192 * 60_000 },
    apps: [
        { slug: 'gmail', calls: 40 },
        { slug: 'unknown-app', calls: 99 },
        { slug: 'hubspot', calls: 20 },
    ],
    pagesRead: 12,
    textChars: 6000,
    filesWritten: 3,
    memory: { agentId: 'scout', content: 'Our ICP is B2B SaaS', recalls: 42 },
    firstRunAt: '2025-03-01T00:00:00.000Z',
}

const services = [
    { slug: 'gmail', name: 'Gmail', icon: '/services/gmail.svg', category: 'productivity' },
    { slug: 'hubspot', name: 'HubSpot', icon: '/services/hubspot.svg', category: 'crm' },
]

const build = (overrides: Partial<Parameters<typeof buildRewindYear>[0]> = {}) =>
    buildRewindYear({
        year: 2026,
        engine,
        workspace: { name: 'Northwind', createdAt: '2025-02-01T10:00:00.000Z', timezone: 'Europe/Paris' },
        agents,
        services,
        reachable: () => true,
        ...overrides,
    })

describe('buildRewindYear', () => {
    it('names the team, coworkers first by runs, without the Chief of Staff nor a deleted coworker', () => {
        const year = build()!
        expect(year.runs).toBe(50)
        expect(year.hoursWorked).toBe(14)
        expect(year.coworkers.map(coworker => [coworker.name, coworker.runs, coworker.hours])).toEqual([
            ['Scout', 30, 10],
            ['Quill', 10, 2],
        ])
        expect(year.longestRun).toEqual({ title: 'Enrich the leads', coworker: 'Scout', minutes: 192 })
    })

    it('moves the hours into the workspace zone, and finds the busiest local day', () => {
        const year = build()!
        expect(year.hourly[9]).toBe(30)
        expect(year.hourly[0]).toBe(10)
        expect(year.hourly[13]).toBe(10)
        expect(year.busiestDay).toEqual({ date: '2026-03-14', runs: 30 })
    })

    it('keeps the apps of the catalog with their name and logo, and estimates the words', () => {
        const year = build()!
        expect(year.apps).toEqual([
            { slug: 'gmail', name: 'Gmail', logo: '/services/gmail.svg', calls: 40 },
            { slug: 'hubspot', name: 'HubSpot', logo: '/services/hubspot.svg', calls: 20 },
        ])
        expect(year.wordsWritten).toBe(1000)
        expect(year.topPercent).toBeNull()
    })

    it('shows the memory only to a member who reaches its coworker', () => {
        expect(build()!.memory).toEqual({ content: 'Our ICP is B2B SaaS', recalls: 42, coworker: 'Scout' })
        expect(build({ reachable: id => id !== 'hub-scout' })!.memory).toBeNull()
    })

    it('shows the title of the longest run only to a member who reaches its coworker', () => {
        expect(build({ reachable: id => id !== 'hub-scout' })!.longestRun).toEqual({ title: '', coworker: 'Scout', minutes: 192 })
    })

    it('tells the first days of a workspace born in the year', () => {
        expect(build()!.startedOn).toBeNull()
        expect(build({ workspace: { name: 'New', createdAt: '2026-10-02T08:00:00.000Z', timezone: 'UTC' } })!.startedOn).toBe('2026-10-02')
    })

    it('has no story below the runs it needs', () => {
        expect(build({ engine: { ...engine, coworkers: [{ agentId: 'scout', runs: 19, workMs: 1, delegatedRuns: 0 }] } })).toBeNull()
    })
})

describe('rewindWindow', () => {
    it('reads the year from midnight to midnight in the workspace zone, up to now', () => {
        expect(rewindWindow(2026, 'Europe/Paris', new Date('2027-01-05T00:00:00Z'))).toEqual({ from: '2025-12-31T23:00:00.000Z', to: '2026-12-31T23:00:00.000Z' })
        expect(rewindWindow(2026, 'UTC', new Date('2026-12-12T10:00:00Z')).to).toBe('2026-12-12T10:00:00.000Z')
    })
})

describe('rewindPersona', () => {
    const office = Array.from({ length: 24 }, (_, hour) => (hour >= 9 && hour < 18 ? 10 : 0))
    const base = { hourly: office, runs: 90, coworkers: 1, delegatedRuns: 0, apps: [] }

    it('reads a night team, then a team that hands work around, then a team of prospectors', () => {
        const night = Array.from({ length: 24 }, (_, hour) => (hour >= 23 || hour < 7 ? 10 : 2))
        expect(rewindPersona({ ...base, hourly: night, runs: night.reduce((a, b) => a + b, 0) })).toBe('night-shift')
        expect(rewindPersona({ ...base, coworkers: 3, delegatedRuns: 20 })).toBe('conductor')
        expect(rewindPersona({ ...base, coworkers: 2, delegatedRuns: 20 })).toBe('researcher')
        expect(rewindPersona({ ...base, apps: [{ calls: 50, category: 'crm' }, { calls: 50, category: 'productivity' }] })).toBe('lead-machine')
        expect(rewindPersona(base)).toBe('researcher')
    })
})
