import { describe, expect, it } from 'vitest'

import { rewindYearOpen } from './period'

describe('rewindYearOpen', () => {
    it('opens the year from 10 December to the end of January', () => {
        expect(rewindYearOpen(new Date('2026-12-09T23:59:00Z'))).toBeNull()
        expect(rewindYearOpen(new Date('2026-12-10T00:00:00Z'))).toBe(2026)
        expect(rewindYearOpen(new Date('2026-12-31T12:00:00Z'))).toBe(2026)
        expect(rewindYearOpen(new Date('2027-01-31T23:00:00Z'))).toBe(2026)
        expect(rewindYearOpen(new Date('2027-02-01T00:00:00Z'))).toBeNull()
        expect(rewindYearOpen(new Date('2027-06-01T00:00:00Z'))).toBeNull()
    })
})
