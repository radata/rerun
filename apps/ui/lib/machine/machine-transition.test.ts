import { describe, expect, it } from 'vitest'

import { transitionView } from './machine-transition'

const now = new Date('2026-12-11T23:12:00Z')
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()

describe('transitionView', () => {
    it('counts down from the time the same backup took last time', () => {
        expect(transitionView({ kind: 'backup', startedAt: minutesAgo(3), expectedMs: 9 * 60_000 }, now)).toEqual({ kind: 'backup', minutesLeft: 6, progress: 1 / 3 })
    })

    it('says nothing of the time left when it has no start or no previous duration', () => {
        expect(transitionView({ kind: 'updating', startedAt: minutesAgo(1), expectedMs: null }, now)).toEqual({ kind: 'updating', minutesLeft: null, progress: null })
        expect(transitionView({ kind: 'restarting', startedAt: null, expectedMs: null }, now)).toEqual({ kind: 'restarting', minutesLeft: null, progress: null })
    })

    it('says the machine comes back in a moment once the expected time is spent, without filling the bar', () => {
        expect(transitionView({ kind: 'backup', startedAt: minutesAgo(1.2), expectedMs: 60_000 }, now)).toEqual({ kind: 'backup', minutesLeft: 0, progress: 0.95 })
    })

    it('stops promising a time once the job runs far longer than the last one', () => {
        expect(transitionView({ kind: 'backup', startedAt: minutesAgo(20), expectedMs: 10 * 60_000 }, now)).toEqual({ kind: 'backup', minutesLeft: null, progress: null })
    })
})
