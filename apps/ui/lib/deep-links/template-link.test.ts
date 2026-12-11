import { describe, expect, it } from 'vitest'

import { shareLinkStepOf, templateLinkStepOf } from './template-link'

const ONBOARDED = { onboarded_at: '2026-01-02T00:00:00Z' }
const ARRIVING = { onboarded_at: null }

describe('templateLinkStepOf', () => {
    it('opens on an onboarded workspace once the Chief of Staff is a companion', () => {
        expect(templateLinkStepOf(ONBOARDED, { waitlisted: false, funnel: 'companion' })).toBe('open')
    })

    it('waits while the Chief of Staff has not answered', () => {
        expect(templateLinkStepOf(ONBOARDED, { waitlisted: false, funnel: 'unknown' })).toBe('wait')
    })

    it('parks the slug behind the waitlist or during the arrival funnel', () => {
        expect(templateLinkStepOf(ONBOARDED, { waitlisted: true, funnel: 'companion' })).toBe('park')
        expect(templateLinkStepOf(ARRIVING, { waitlisted: false, funnel: 'unknown' })).toBe('park')
    })
})

describe('shareLinkStepOf', () => {
    it('opens on an onboarded workspace', () => {
        expect(shareLinkStepOf(ONBOARDED, false)).toBe('open')
    })

    it('parks the token during the arrival funnel', () => {
        expect(shareLinkStepOf(ARRIVING, false)).toBe('park')
    })

    it('parks it and closes the page behind the waitlist', () => {
        expect(shareLinkStepOf(ONBOARDED, true)).toBe('park_and_close')
        expect(shareLinkStepOf(ARRIVING, true)).toBe('park_and_close')
    })
})
