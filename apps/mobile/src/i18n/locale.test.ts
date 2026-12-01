import { appLocaleOf } from '@/i18n/locale'
import { messagesFor } from '@/i18n/messages'

describe('Dutch beta', () => {
    it('uses the account choice but does not choose Dutch from the phone language', () => {
        expect(appLocaleOf('nl', ['en'])).toBe('nl')
        expect(appLocaleOf(null, ['nl-NL', 'en'])).toBe('en')
    })

    it('uses translated messages and falls back to English for the rest', () => {
        expect(messagesFor('nl').chatErrors.generic).toBe('Er is iets misgegaan. Probeer je bericht opnieuw te verzenden.')
        expect(messagesFor('nl').mobileCommon.actions.close).toBe(messagesFor('en').mobileCommon.actions.close)
    })
})
