import { FOREMAN_AGENT_ID } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'

import { countedUnseenRuns, groupUnseenRuns, unseenCount, unseenCountsByAgent, unseenGroupLabel, withoutSeenLocally, type UnseenRun } from './unseen-runs'

const run = (over: Partial<UnseenRun>): UnseenRun => ({
    session_id: 's1',
    agent_id: 'a1',
    title: 'Find founders in Lyon',
    source: 'dashboard',
    slug: null,
    message: 'Found 20 founders.',
    last_at: '2026-10-20T10:00:00Z',
    run_count: 1,
    automation_name: null,
    ...over,
})

describe('groupUnseenRuns', () => {
    it('folds every run of one scheduled task into one line, newest first', () => {
        const groups = groupUnseenRuns([
            run({ session_id: 'h2', source: 'schedule', slug: 'hourly', title: 'schedule: hourly', last_at: '2026-10-20T12:00:00Z' }),
            run({ session_id: 'c1', last_at: '2026-10-20T11:00:00Z', run_count: 2 }),
            run({ session_id: 'h1', source: 'schedule', slug: 'hourly', title: 'schedule: hourly', last_at: '2026-10-20T09:00:00Z' }),
        ])
        expect(groups.map(g => [g.key, g.count, g.latestSessionId])).toEqual([
            ['a1:schedule:hourly', 2, 'h2'],
            ['c1', 2, 'c1'],
        ])
        expect(groups[0].sessionIds).toEqual(['h2', 'h1'])
    })

    it('keeps two conversations apart, even with the same title', () => {
        expect(groupUnseenRuns([run({ session_id: 'c1' }), run({ session_id: 'c2' })])).toHaveLength(2)
    })
})

describe('unseenGroupLabel', () => {
    const [scheduled] = groupUnseenRuns([run({ source: 'schedule', slug: 'call-back', title: 'Called Anna back', automation_name: 'Call Anna back at 7pm' })])

    it('names a scheduled task after the schedule while it exists', () => {
        expect(unseenGroupLabel(scheduled, new Map([['a1:call-back', 'Call Anna back']]))).toBe('Call Anna back')
    })

    it('keeps the name its session kept once the task deleted itself, then falls back on the slug', () => {
        expect(unseenGroupLabel(scheduled, new Map())).toBe('Call Anna back at 7pm')
        expect(unseenGroupLabel({ ...scheduled, automationName: null }, new Map())).toBe('call-back')
    })

    it('leaves a trigger under its slug and a conversation under its title', () => {
        expect(unseenGroupLabel({ ...scheduled, source: 'trigger' }, new Map())).toBe('call-back')
        expect(unseenGroupLabel(groupUnseenRuns([run({})])[0], new Map())).toBe('Find founders in Lyon')
    })
})

describe('unseenCount', () => {
    it('counts runs, not conversations', () => {
        expect(unseenCount([run({ run_count: 3 }), run({ session_id: 's2' })])).toBe(4)
    })
})

describe('withoutSeenLocally', () => {
    it('hides a conversation read in this tab until a newer run lands in it', () => {
        const seenAt = new Date('2026-10-20T10:30:00Z').getTime()
        expect(withoutSeenLocally([run({})], { s1: seenAt })).toEqual([])
        expect(withoutSeenLocally([run({ last_at: '2026-10-20T11:00:00Z' })], { s1: seenAt })).toHaveLength(1)
    })

    it('hides a conversation whose read the server has not stamped yet, whatever its last run', () => {
        expect(withoutSeenLocally([run({ last_at: '2099-01-01T00:00:00Z' })], { s1: Number.POSITIVE_INFINITY })).toEqual([])
    })
})

describe('unseenCountsByAgent', () => {
    it('counts the conversations of each coworker, however many runs one holds', () => {
        const counts = unseenCountsByAgent([run({ session_id: 's1', run_count: 3 }), run({ session_id: 's2', run_count: 0 }), run({ session_id: 's3', agent_id: 'a2' })])
        expect([...counts]).toEqual([
            ['a1', 2],
            ['a2', 1],
        ])
    })
})

// RER-927: under « Only when I am needed » an hourly routine that found nothing put a number on its coworker.
describe('countedUnseenRuns', () => {
    const routine = [run({ session_id: 's1', source: 'schedule', slug: 'hourly' }), run({ session_id: 's2', source: 'schedule', slug: 'hourly' }), run({ session_id: 's3', agent_id: 'a2' })]

    it('keeps every run under the default setting', () => {
        expect(countedUnseenRuns(routine, {}, null)).toHaveLength(3)
    })

    it('keeps none under « Only when I am needed »', () => {
        expect(countedUnseenRuns(routine, { version: 2, scope: 'needed' }, null)).toEqual([])
    })

    it('keeps the runs of a coworker set to « All activity »', () => {
        const kept = countedUnseenRuns(routine, { version: 2, scope: 'needed', coworkers: { a2: { mode: 'everything' } } }, null)
        expect(kept.map(r => r.session_id)).toEqual(['s3'])
    })

    it("reads the Chief of Staff's runs under its own setting, not its row's", () => {
        const chief = [run({ session_id: 'c1', agent_id: 'chief-row' })]
        expect(countedUnseenRuns(chief, { version: 2, scope: 'needed', coworkers: { [FOREMAN_AGENT_ID]: { mode: 'everything' } } }, 'chief-row')).toHaveLength(1)
        expect(countedUnseenRuns(chief, { version: 2, scope: 'needed', coworkers: { 'chief-row': { mode: 'everything' } } }, 'chief-row')).toEqual([])
    })
})
