// Read by every translation Rerun makes with a model: the language packs (`pnpm i18n:translate`) and
// the content stored in the database that is shown translated (the What's new announcements).

export type Glossary = {
    keep?: string[]
    translations?: Record<string, Record<string, string>>
    tone?: Record<string, string>
    rules?: string[]
}

// The names the model is told to translate into: more precise than `languageName` of `locales.ts`
// (which pack of Portuguese, of Arabic, of Chinese).
export const LANGUAGE_NAMES: Record<string, string> = {
    fr: 'French',
    es: 'Spanish',
    de: 'German',
    it: 'Italian',
    pt: 'Brazilian Portuguese',
    nl: 'Dutch',
    tr: 'Turkish',
    ar: 'Modern Standard Arabic',
    zh: 'Simplified Chinese (Mainland China)',
    'zh-TW': 'Traditional Chinese (Taiwan)',
    he: 'Hebrew',
    ko: 'Korean',
    ro: 'Romanian',
    uk: 'Ukrainian',
    vi: 'Vietnamese',
    ja: 'Japanese',
}

// The tone, the words kept as they are, the words imposed and the rules of the glossary, for one language.
export function glossaryInstructions(glossary: Glossary, locale: string): string[] {
    const imposed = Object.entries(glossary.translations ?? {}).flatMap(([term, byLocale]) => (byLocale[locale] ? [`- "${term}" → "${byLocale[locale]}"`] : []))
    return [
        `Tone: ${glossary.tone?.[locale] ?? 'the usual register of SaaS products in that language.'}`,
        `Keep these words exactly as written: ${(glossary.keep ?? []).join(', ')}.`,
        imposed.length ? `Use these translations:\n${imposed.join('\n')}` : '',
        `Rules:\n${(glossary.rules ?? []).map(rule => `- ${rule}`).join('\n')}`,
    ].filter(Boolean)
}
