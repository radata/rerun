import { createHash } from 'node:crypto'
import { isRecord } from '@rerun/contracts'

import type { Json } from '@/app/api/database.types'

export type ChangelogText = { title: string; body_md: string; image_alt: string | null }

export type ChangelogTranslation = { title: string; body_md: string; image_alt: string | null; source: string }

export type ChangelogTranslations = Record<string, ChangelogTranslation>

export const changelogEnglishText = ({ title, body_md, image_alt }: ChangelogText): ChangelogText => ({ title, body_md, image_alt })

export function changelogSourceHash({ title, body_md, image_alt }: ChangelogText): string {
    return createHash('sha256')
        .update(JSON.stringify([title, body_md, image_alt ?? '']))
        .digest('hex')
        .slice(0, 16)
}

export function parseChangelogTranslations(value: Json | undefined): ChangelogTranslations {
    if (!isRecord(value)) return {}
    const translations: ChangelogTranslations = {}
    for (const [locale, translation] of Object.entries(value)) {
        if (!isRecord(translation)) continue
        const { title, body_md, image_alt, source } = translation
        if (typeof title !== 'string' || typeof body_md !== 'string' || typeof source !== 'string') continue
        translations[locale] = { title, body_md, image_alt: typeof image_alt === 'string' ? image_alt : null, source }
    }
    return translations
}

// A translation made from an older English text is never served: the entry shows in English until it
// is translated again.
export function localizedChangelogText(entry: ChangelogText & { translations: Json }, locale: string): ChangelogText {
    const english = changelogEnglishText(entry)
    const translation = parseChangelogTranslations(entry.translations)[locale]
    if (!translation || translation.source !== changelogSourceHash(english)) return english
    return { title: translation.title, body_md: translation.body_md, image_alt: entry.image_alt === null ? null : (translation.image_alt ?? entry.image_alt) }
}
