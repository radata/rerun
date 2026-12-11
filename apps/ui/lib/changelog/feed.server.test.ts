import { describe, expect, it } from 'vitest'

import { fakeSupabase } from '@/test/supabase-fake'

import { readChangelogFeed } from './feed.server'
import { changelogSourceHash } from './translations'

const SEEN = '2026-12-01T00:00:00.000Z'
const LATER = '2026-12-10T00:00:00.000Z'

const entry = (slug: string, published_at: string, translations: object = {}) => ({ id: slug, slug, title: slug, body_md: 'Body.', image_url: null, image_dark_url: null, dialog_image_url: null, dialog_image_dark_url: null, image_alt: null, translations, published_at })

type Account = { signed_up_at: string | null; changelog_seen_at: string; organization_changelog_seen_at: string }

function db(user: Account | null, entries = [entry('newer', '2026-12-05T00:00:00.000Z'), entry('older', '2026-11-20T00:00:00.000Z')]) {
    return fakeSupabase(table => {
        if (table === 'users') return { data: user }
        if (table === 'changelog_entries') return { data: entries }
        return undefined
    })
}

const account = (cursors: Partial<Account> = {}): Account => ({ signed_up_at: SEEN, changelog_seen_at: SEEN, organization_changelog_seen_at: SEEN, ...cursors })

const audienceFilter = (fake: ReturnType<typeof fakeSupabase>) => fake.chainsOn('changelog_entries')[0]?.find(call => call.method === 'in' && call.args[0] === 'audience')?.args[1]

describe('readChangelogFeed', () => {
    it('reads only the entries of the side it is asked for', async () => {
        const app = db(account())
        await readChangelogFeed(app.client, 'user', 'app', 'en')
        expect(audienceFilter(app)).toEqual(['rerun', 'both'])

        const console = db(account())
        await readChangelogFeed(console.client, 'user', 'console', 'en')
        expect(audienceFilter(console)).toEqual(['white_label', 'both'])
    })

    it('reads only the announcements, on both sides: an improvement or a fix never shows in the app nor the console', async () => {
        for (const side of ['app', 'console'] as const) {
            const fake = db(account())
            await readChangelogFeed(fake.client, 'user', side, 'en')
            expect(fake.chainsOn('changelog_entries')[0]).toContainEqual(expect.objectContaining({ method: 'eq', args: ['level', 'highlight'] }))
        }
    })

    it('marks unread what was published after the cursor', async () => {
        const feed = await readChangelogFeed(db(account()).client, 'user', 'console', 'en')
        expect(feed.seenAt).toBe(SEEN)
        expect(feed.side).toBe('console')
        expect(feed.entries.map(({ slug, unread }) => [slug, unread])).toEqual([
            ['newer', true],
            ['older', false],
        ])
    })

    it('keeps one cursor per side: what was read in the app leaves the console unread, and the other way round', async () => {
        const readInTheApp = account({ changelog_seen_at: LATER })
        const console = await readChangelogFeed(db(readInTheApp).client, 'user', 'console', 'en')
        expect(console.seenAt).toBe(SEEN)
        expect(console.entries.find(entry => entry.slug === 'newer')?.unread).toBe(true)

        const readInTheConsole = account({ organization_changelog_seen_at: LATER })
        const app = await readChangelogFeed(db(readInTheConsole).client, 'user', 'app', 'en')
        expect(app.seenAt).toBe(SEEN)
        expect(app.entries.find(entry => entry.slug === 'newer')?.unread).toBe(true)
    })

    it('gives nothing to an account not yet signed up, without reading the entries', async () => {
        const fake = db(account({ signed_up_at: null }))
        expect(await readChangelogFeed(fake.client, 'user', 'console', 'en')).toEqual({ entries: [], seenAt: null, side: 'console' })
        expect(fake.chainsOn('changelog_entries')).toEqual([])
    })

    it('speaks the interface language when the entry has it, and English otherwise', async () => {
        const source = changelogSourceHash({ title: 'translated', body_md: 'Body.', image_alt: null })
        const translated = entry('translated', '2026-12-05T00:00:00.000Z', { es: { title: 'Traducido', body_md: 'Cuerpo.', image_alt: null, source } })
        const untranslated = entry('untranslated', '2026-11-20T00:00:00.000Z')

        const spanish = await readChangelogFeed(db(account(), [translated, untranslated]).client, 'user', 'app', 'es')
        expect(spanish.entries.map(({ title, bodyMd }) => [title, bodyMd])).toEqual([
            ['Traducido', 'Cuerpo.'],
            ['untranslated', 'Body.'],
        ])

        const french = await readChangelogFeed(db(account(), [translated]).client, 'user', 'app', 'fr')
        expect(french.entries[0]?.title).toBe('translated')
    })

    it('reads the translations with the entries', async () => {
        const fake = db(account())
        await readChangelogFeed(fake.client, 'user', 'app', 'es')
        expect(fake.chainsOn('changelog_entries')[0]?.find(call => call.method === 'select')?.args[0]).toContain('translations')
    })
})
