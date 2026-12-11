import { describe, expect, it } from 'vitest'
import { RERUN_BUDGET_ERROR_CODE, RUN_ERROR_CODES } from '@rerun/contracts'
import { decideBudgetNotice, suppressesErrorEmail } from './budget-notice'

describe('decideBudgetNotice', () => {
    it('inserts and emails a normal workspace on the first notice', () => {
        expect(decideBudgetNotice({ recentNoticeExists: false })).toEqual({ insert: true, email: true })
    })

    it('does nothing while a recent notice exists', () => {
        expect(decideBudgetNotice({ recentNoticeExists: true })).toEqual({ insert: false, email: false })
    })
})

describe('suppressesErrorEmail', () => {
    it('suppresses an error carrying the budget code', () => {
        expect(suppressesErrorEmail('error', { errorCode: RERUN_BUDGET_ERROR_CODE })).toBe(true)
        // A restart reports every conversation it interrupted at once.
        expect(suppressesErrorEmail('error', { errorCode: RUN_ERROR_CODES.engineRestarted })).toBe(true)
        // An account turned away has one alert of its own.
        expect(suppressesErrorEmail('error', { errorCode: RUN_ERROR_CODES.unauthorized })).toBe(true)
    })

    it('leaves other errors alone', () => {
        expect(suppressesErrorEmail('error', { errorCode: 'other' })).toBe(false)
        expect(suppressesErrorEmail('error', {})).toBe(false)
        expect(suppressesErrorEmail('error', null)).toBe(false)
        expect(suppressesErrorEmail('error', undefined)).toBe(false)
    })

    it('never suppresses non-error kinds', () => {
        expect(suppressesErrorEmail('done', { errorCode: RERUN_BUDGET_ERROR_CODE })).toBe(false)
        expect(suppressesErrorEmail('info', { errorCode: RERUN_BUDGET_ERROR_CODE })).toBe(false)
    })
})
