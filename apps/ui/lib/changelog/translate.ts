import 'server-only'
import { DEFAULT_LOCALE, LOCALES } from '@rerun/i18n'
import { glossaryInstructions, LANGUAGE_NAMES } from '@rerun/i18n/glossary'
import glossary from '@rerun/i18n/glossary.json'
import type { SupabaseClient } from '@supabase/supabase-js'
import { generateObject } from 'ai'
import { z } from 'zod'

import type { Database } from '@/app/api/database.types'
import { hasOpenRouterKey, openrouter } from '@/lib/ai/openrouter'
import { selectAll, selectMaybeSingle } from '@/supabase/supabase-helpers'

import { changelogEnglishText, changelogSourceHash, parseChangelogTranslations, type ChangelogText, type ChangelogTranslation, type ChangelogTranslations } from './translations'

const TRANSLATION_MODEL = 'anthropic/claude-sonnet-5.5'
const TIMEOUT_MS = 120_000
const TARGET_LOCALES = LOCALES.filter(locale => locale !== DEFAULT_LOCALE)
const TRANSLATED_COLUMNS = ['id', 'slug', 'title', 'body_md', 'image_alt', 'level', 'translations'] as const

type TranslatedRow = Pick<Database['public']['Tables']['changelog_entries']['Row'], (typeof TRANSLATED_COLUMNS)[number]>

const translationSchema = z.object({ title: z.string(), body_md: z.string(), image_alt: z.string() })

// Only the announcements are shown in the app: an improvement or a fix lives on the English public page.
export function staleLocales(row: TranslatedRow): string[] {
    if (row.level !== 'highlight') return []
    const source = changelogSourceHash(changelogEnglishText(row))
    const translations = parseChangelogTranslations(row.translations)
    return TARGET_LOCALES.filter(locale => translations[locale]?.source !== source)
}

const linkTargetsOf = (markdown: string) => [...markdown.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map(match => match[1]).sort()

export function translationProblem(english: ChangelogText, translated: z.infer<typeof translationSchema>): string | null {
    if (!translated.title.trim()) return 'empty title'
    if (english.body_md.trim() && !translated.body_md.trim()) return 'empty body'
    if (linkTargetsOf(english.body_md).join('\n') !== linkTargetsOf(translated.body_md).join('\n')) return 'links or images changed'
    return null
}

function systemPrompt(locale: string): string {
    return [
        `You translate the "What's new" announcements of Rerun, a SaaS product where AI coworkers do work for a team, from English to ${LANGUAGE_NAMES[locale] ?? locale}. The person reads them inside the app, in their interface language.`,
        ...glossaryInstructions(glossary, locale),
        'The body is Markdown: keep its structure, its links, its URLs, its images and its code exactly as they are, and translate only the words. The title stays a short headline, with the capitalization titles take in the target language. image_alt is the alternative text of the visual.',
    ].join('\n\n')
}

async function translateInto(english: ChangelogText, locale: string): Promise<ChangelogTranslation | null> {
    try {
        const { object } = await generateObject({
            model: openrouter(TRANSLATION_MODEL),
            schema: translationSchema,
            system: systemPrompt(locale),
            prompt: JSON.stringify({ title: english.title, body_md: english.body_md, image_alt: english.image_alt ?? '' }, null, 2),
            temperature: 0,
            abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        })
        const problem = translationProblem(english, object)
        if (problem) {
            console.error(`[changelog] ${locale} translation dropped: ${problem}`)
            return null
        }
        return { title: object.title.trim(), body_md: object.body_md.trim(), image_alt: english.image_alt ? object.image_alt.trim() || null : null, source: changelogSourceHash(english) }
    } catch (err) {
        console.error(`[changelog] ${locale} translation failed`, err instanceof Error ? err.message : err)
        return null
    }
}

// Translates the languages an announcement lacks, or whose translation was made from an older English
// text. A language that fails stays in English until the next write or the next catch-up. Without an
// OpenRouter key (a self-hosted install), nothing is translated and the What's new stays in English.
export async function translateChangelogEntry(supabase: SupabaseClient<Database>, id: string): Promise<string[]> {
    if (!hasOpenRouterKey()) return []
    const { data: row, error } = await selectMaybeSingle(supabase, 'changelog_entries', TRANSLATED_COLUMNS, { id })
    if (error) throw new Error(error.message)
    if (!row) return []
    const locales = staleLocales(row)
    if (!locales.length) return []

    const english = changelogEnglishText(row)
    const results = await Promise.all(locales.map(async locale => [locale, await translateInto(english, locale)] as const))
    const added: ChangelogTranslations = Object.fromEntries(results.filter((result): result is readonly [string, ChangelogTranslation] => result[1] !== null))
    if (!Object.keys(added).length) return []

    // Read again: a write that landed while the model was translating keeps what it brought, and an
    // English text corrected meanwhile is translated by the pass its own save started, never by this one.
    const { data: current, error: rereadError } = await selectMaybeSingle(supabase, 'changelog_entries', ['title', 'body_md', 'image_alt', 'translations'] as const, { id })
    if (rereadError) throw new Error(rereadError.message)
    if (!current || changelogSourceHash(changelogEnglishText(current)) !== changelogSourceHash(english)) return []
    const translations = { ...parseChangelogTranslations(current.translations), ...added }
    const { error: writeError } = await supabase.from('changelog_entries').update<Database['public']['Tables']['changelog_entries']['Update']>({ translations }).eq('id', id)
    if (writeError) throw new Error(writeError.message)
    return Object.keys(added)
}

export async function translateChangelogEntryInBackground(supabase: SupabaseClient<Database>, id: string): Promise<void> {
    try {
        await translateChangelogEntry(supabase, id)
    } catch (err) {
        console.error('[changelog] translation failed', err instanceof Error ? err.message : err)
    }
}

async function readStaleAnnouncements(supabase: SupabaseClient<Database>): Promise<TranslatedRow[]> {
    const { data, error } = await selectAll(supabase, 'changelog_entries', TRANSLATED_COLUMNS, { level: 'highlight' }, { column: 'created_at', ascending: false })
    if (error) throw new Error(error.message)
    return (data ?? []).filter(row => staleLocales(row).length > 0)
}

export async function listStaleChangelogEntries(supabase: SupabaseClient<Database>): Promise<{ slug: string; locales: string[] }[]> {
    return (await readStaleAnnouncements(supabase)).map(row => ({ slug: row.slug, locales: staleLocales(row) }))
}

// The catch-up: every announcement with a language missing or outdated, one after the other.
export async function translateStaleChangelogEntries(supabase: SupabaseClient<Database>): Promise<{ slug: string; locales: string[] }[]> {
    if (!hasOpenRouterKey()) return []
    const translated: { slug: string; locales: string[] }[] = []
    for (const row of await readStaleAnnouncements(supabase)) translated.push({ slug: row.slug, locales: await translateChangelogEntry(supabase, row.id) })
    return translated
}
