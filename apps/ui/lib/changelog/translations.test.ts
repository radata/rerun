import { describe, expect, it } from 'vitest'

import { changelogSourceHash, localizedChangelogText, parseChangelogTranslations } from './translations'

const english = { title: 'Calendar sync', body_md: 'Your coworkers read your calendar.', image_alt: 'A calendar' }
const spanish = { title: 'Sincronización del calendario', body_md: 'Tus coworkers leen tu calendario.', image_alt: 'Un calendario' }

describe('localizedChangelogText', () => {
    it('serves the translation of the locale asked for', () => {
        const entry = { ...english, translations: { es: { ...spanish, source: changelogSourceHash(english) } } }
        expect(localizedChangelogText(entry, 'es')).toEqual(spanish)
    })

    it('falls back on English for a locale without a translation, and for English itself', () => {
        const entry = { ...english, translations: { es: { ...spanish, source: changelogSourceHash(english) } } }
        expect(localizedChangelogText(entry, 'fr')).toEqual(english)
        expect(localizedChangelogText(entry, 'en')).toEqual(english)
    })

    it('never serves a translation made from an older English text', () => {
        const entry = { ...english, translations: { es: { ...spanish, source: changelogSourceHash({ ...english, title: 'Calendar' }) } } }
        expect(localizedChangelogText(entry, 'es')).toEqual(english)
    })

    it('keeps no alternative text where the English has none', () => {
        const noAlt = { ...english, image_alt: null }
        const entry = { ...noAlt, translations: { es: { ...spanish, source: changelogSourceHash(noAlt) } } }
        expect(localizedChangelogText(entry, 'es').image_alt).toBeNull()
    })

    it('keeps the English alternative text when the translation has none', () => {
        const entry = { ...english, translations: { es: { ...spanish, image_alt: null, source: changelogSourceHash(english) } } }
        expect(localizedChangelogText(entry, 'es')).toEqual({ ...spanish, image_alt: english.image_alt })
    })
})

describe('parseChangelogTranslations', () => {
    it('drops what is not a translation', () => {
        expect(parseChangelogTranslations(null)).toEqual({})
        expect(parseChangelogTranslations({ es: 'hola', fr: { title: 'Titre' }, de: { title: 'Titel', body_md: 'Text', source: 'abc' } })).toEqual({ de: { title: 'Titel', body_md: 'Text', image_alt: null, source: 'abc' } })
    })
})
