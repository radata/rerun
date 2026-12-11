import { beforeEach, describe, expect, it, vi } from 'vitest'

import { listStaleChangelogEntries, staleLocales, translateChangelogEntry, translateStaleChangelogEntries, translationProblem } from './translate'
import { changelogSourceHash } from './translations'
import type { Json } from '@/app/api/database.types'

const { generateObject, hasOpenRouterKey, selectMaybeSingle, selectAll } = vi.hoisted(() => ({
    generateObject: vi.fn(),
    hasOpenRouterKey: vi.fn(() => true),
    selectMaybeSingle: vi.fn(),
    selectAll: vi.fn(),
}))

vi.mock('ai', () => ({ generateObject }))
vi.mock('@/lib/ai/openrouter', () => ({ hasOpenRouterKey, openrouter: (model: string) => model }))
vi.mock('@/supabase/supabase-helpers', () => ({ selectMaybeSingle, selectAll }))

const english = { title: 'Calendar sync', body_md: 'Read [the guide](https://docs.rerun.build/calendar).\n\n![Calendar](https://cdn.rerun.build/a.png)', image_alt: 'A calendar' }
const source = changelogSourceHash(english)
const OTHER_LOCALES = 15

const row = (translations: Json = {}, level = 'highlight') => ({ id: 'entry-id', slug: 'calendar-sync', ...english, level, translations })

function fakeClient() {
    const eq = vi.fn(async () => ({ error: null }))
    const update = vi.fn(() => ({ eq }))
    return { client: { from: vi.fn(() => ({ update })) } as never, update }
}

const answer = (locale: string) => ({ title: `${english.title} (${locale})`, body_md: `${english.body_md} (${locale})`, image_alt: `${english.image_alt} (${locale})` })

describe('staleLocales', () => {
    it('lists every language of the app but English for an announcement never translated', () => {
        const locales = staleLocales(row())
        expect(locales).toHaveLength(OTHER_LOCALES)
        expect(locales).toContain('es')
        expect(locales).not.toContain('en')
    })

    it('leaves out the languages translated from the current English, and keeps the outdated ones', () => {
        const locales = staleLocales(row({ es: { ...answer('es'), source }, fr: { ...answer('fr'), source: 'older' } }))
        expect(locales).not.toContain('es')
        expect(locales).toContain('fr')
    })

    it('never translates an improvement nor a fix: they only show on the English public page', () => {
        expect(staleLocales(row({}, 'improvement'))).toEqual([])
        expect(staleLocales(row({}, 'fix'))).toEqual([])
    })
})

describe('translationProblem', () => {
    it('refuses a translation that lost or changed a link or an image', () => {
        expect(translationProblem(english, answer('es'))).toBeNull()
        expect(translationProblem(english, { ...answer('es'), body_md: 'Lee [la guía](https://docs.rerun.build/es/calendar).\n\n![Calendario](https://cdn.rerun.build/a.png)' })).toBe('links or images changed')
        expect(translationProblem(english, { ...answer('es'), body_md: 'Lee la guía.' })).toBe('links or images changed')
    })

    it('refuses an empty title or body', () => {
        expect(translationProblem(english, { ...answer('es'), title: ' ' })).toBe('empty title')
        expect(translationProblem(english, { ...answer('es'), body_md: '' })).toBe('empty body')
    })
})

describe('translateChangelogEntry', () => {
    beforeEach(() => {
        generateObject.mockReset()
        generateObject.mockImplementation(async ({ system }: { system: string }) => ({ object: answer(system.includes('to Spanish') ? 'es' : 'other') }))
        hasOpenRouterKey.mockReturnValue(true)
        selectMaybeSingle.mockReset()
    })

    it('translates only the languages missing, and keeps the ones already there', async () => {
        const translated = Object.fromEntries(staleLocales(row()).filter(locale => locale !== 'es').map(locale => [locale, { ...answer(locale), source }]))
        selectMaybeSingle.mockResolvedValue({ data: row(translated), error: null })
        const { client, update } = fakeClient()

        expect(await translateChangelogEntry(client, 'entry-id')).toEqual(['es'])
        expect(generateObject).toHaveBeenCalledTimes(1)
        const written = (update.mock.calls[0] as unknown as [{ translations: Record<string, { title: string; source: string }> }])[0].translations
        expect(written.es).toEqual({ ...answer('es'), source })
        expect(Object.keys(written)).toHaveLength(OTHER_LOCALES)
    })

    it('leaves a language in English when its answer fails a check or the model fails', async () => {
        selectMaybeSingle.mockResolvedValue({ data: row(), error: null })
        generateObject.mockImplementation(async ({ system }: { system: string }) => {
            if (system.includes('to Spanish')) return { object: { ...answer('es'), body_md: 'Sin enlaces.' } }
            if (system.includes('to French')) throw new Error('timeout')
            return { object: answer('other') }
        })
        const { client } = fakeClient()

        const locales = await translateChangelogEntry(client, 'entry-id')

        expect(locales).toHaveLength(OTHER_LOCALES - 2)
        expect(locales).not.toContain('es')
        expect(locales).not.toContain('fr')
    })

    it('writes nothing when the English was corrected while the model was translating', async () => {
        selectMaybeSingle.mockResolvedValueOnce({ data: row(), error: null }).mockResolvedValueOnce({ data: { ...row(), title: 'Calendar sync, corrected' }, error: null })
        generateObject.mockResolvedValue({ object: answer('any') })
        const { client, update } = fakeClient()

        expect(await translateChangelogEntry(client, 'entry-id')).toEqual([])
        expect(update).not.toHaveBeenCalled()
    })

    it('does nothing without an OpenRouter key', async () => {
        hasOpenRouterKey.mockReturnValue(false)
        const { client, update } = fakeClient()

        expect(await translateChangelogEntry(client, 'entry-id')).toEqual([])
        expect(selectMaybeSingle).not.toHaveBeenCalled()
        expect(update).not.toHaveBeenCalled()
    })

    it('does nothing for a fix', async () => {
        selectMaybeSingle.mockResolvedValue({ data: row({}, 'fix'), error: null })
        const { client, update } = fakeClient()

        expect(await translateChangelogEntry(client, 'entry-id')).toEqual([])
        expect(generateObject).not.toHaveBeenCalled()
        expect(update).not.toHaveBeenCalled()
    })
})

describe('translateStaleChangelogEntries', () => {
    it('translates only the announcements that lack a language', async () => {
        hasOpenRouterKey.mockReturnValue(true)
        const complete = Object.fromEntries(staleLocales(row()).map(locale => [locale, { ...answer(locale), source }]))
        selectAll.mockResolvedValue({ data: [{ ...row(complete), id: 'done', slug: 'done' }, { ...row(), id: 'todo', slug: 'todo' }], error: null })
        selectMaybeSingle.mockReset()
        selectMaybeSingle.mockResolvedValue({ data: row(), error: null })
        generateObject.mockResolvedValue({ object: answer('any') })

        const result = await translateStaleChangelogEntries(fakeClient().client)

        expect(result.map(({ slug }) => slug)).toEqual(['todo'])
        expect(selectMaybeSingle).toHaveBeenCalledWith(expect.anything(), 'changelog_entries', expect.anything(), { id: 'todo' })
        expect((await listStaleChangelogEntries(fakeClient().client)).map(({ slug, locales }) => [slug, locales.length])).toEqual([['todo', OTHER_LOCALES]])
    })
})
