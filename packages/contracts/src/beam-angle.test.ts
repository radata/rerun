import { describe, expect, it } from 'vitest'

import { beamAngle } from './beam-angle.js'

describe('beamAngle', () => {
    it('keeps the angles the icon tiles and the model chips always had', () => {
        expect(beamAngle('')).toBe(0)
        expect(beamAngle('a')).toBe(97)
        expect(beamAngle(':r1:')).toBe(129)
        expect(beamAngle('«r3»')).toBe(343)
        expect(beamAngle('gpt-4o')).toBe(227)
        expect(beamAngle('anthropic/claude-opus-5-5')).toBe(251)
    })

    it('stays within a turn for a seed long enough to overflow the hash', () => {
        expect(beamAngle('6f1c2a9e-3b7d-4c8e-9a1f-2d5e7b3c9a10')).toBe(348)
        for (const seed of ['x'.repeat(200), '🙂'.repeat(50)]) {
            const angle = beamAngle(seed)
            expect(angle).toBeGreaterThanOrEqual(0)
            expect(angle).toBeLessThan(360)
        }
    })
})
