import { CHANGELOG_AUDIENCES, CHANGELOG_LEVELS, type ChangelogAudience, type ChangelogLevel } from '@rerun/contracts'
import type { Database } from '@/app/api/database.types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { after } from 'next/server'
import { z } from 'zod'
import { revalidateLanding } from '@/lib/landing-revalidate'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { normalizeChangelogImage } from './images'
import { translateChangelogEntryInBackground } from './translate'

export const CHANGELOG_PATH = '/changelog'

export type ChangelogEntryInput = {
    slug: string
    title: string
    body_md: string
    image_url: string
    image_dark_url: string
    dialog_image_url: string
    dialog_image_dark_url: string
    image_alt: string
    // Left out, an entry keeps the audience it has, and a new one is for the Rerun app.
    audience?: ChangelogAudience
    // Left out, an entry keeps the level it has, and a new one is an announcement.
    level?: ChangelogLevel
    publish: boolean
    published_at?: string
}

export const ANNOUNCEMENT_NEEDS_VISUAL = 'An announcement needs a visual to be published'

// Read by the form and by the Draft badge of the admin, the way /release publishes the drafts.
export const announcementLacksVisual = (level: string | undefined, imageUrl: string | null) => (level ?? 'highlight') === 'highlight' && !imageUrl?.trim()

export const changelogEntrySchema = z
    .object({
        slug: z
            .string()
            .trim()
            .min(1)
            .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be kebab-case'),
        title: z.string().trim().min(1).max(80),
        body_md: z.string().trim().default(''),
        image_url: z.string().default(''),
        image_dark_url: z.string().default(''),
        dialog_image_url: z.string().default(''),
        dialog_image_dark_url: z.string().default(''),
        image_alt: z.string().default(''),
        audience: z.enum(CHANGELOG_AUDIENCES).optional(),
        level: z.enum(CHANGELOG_LEVELS).optional(),
        publish: z.boolean().default(false),
        published_at: z.iso.datetime({ offset: true }).optional(),
    })
    .strict()
    .refine(entry => !entry.published_at || entry.publish, { path: ['published_at'], message: 'published_at needs publish: true' })
    .refine(entry => !entry.published_at || Date.parse(entry.published_at) <= Date.now(), { path: ['published_at'], message: 'published_at cannot be in the future' })

type SavedLevel = { level: string; audience: string } | null

// Checked on the entry as it will be saved: a level or an audience left out keeps the one the row has.
export function changelogLevelProblem(input: Pick<ChangelogEntryInput, 'level' | 'audience' | 'body_md' | 'image_url' | 'publish'>, saved: SavedLevel): string | null {
    const level = input.level ?? saved?.level ?? 'highlight'
    const audience = input.audience ?? saved?.audience ?? 'rerun'
    if (level !== 'fix' && !input.body_md.trim()) return 'Only a fix can go without a body'
    if (input.publish && announcementLacksVisual(level, input.image_url)) return ANNOUNCEMENT_NEEDS_VISUAL
    // An improvement or a fix only shows on the public page, which never lists what is meant for white label organizations.
    if (level !== 'highlight' && audience === 'white_label') return 'An improvement or a fix shows only on the public page: it cannot be for white label admins only'
    return null
}

export type WriteResult = { ok: true; slug: string; entry: Database['public']['Tables']['changelog_entries']['Row'] } | { ok: false; status: number; error: string }

export function toRow(input: ChangelogEntryInput): Database['public']['Tables']['changelog_entries']['Insert'] {
    return {
        slug: input.slug.trim(),
        title: input.title.trim(),
        body_md: input.body_md.trim(),
        image_url: input.image_url.trim() || null,
        image_dark_url: input.image_dark_url.trim() || null,
        dialog_image_url: input.dialog_image_url.trim() || null,
        dialog_image_dark_url: input.dialog_image_dark_url.trim() || null,
        image_alt: input.image_alt.trim() || null,
        ...(input.audience ? { audience: input.audience } : {}),
        ...(input.level ? { level: input.level } : {}),
    }
}

// An announcement never picks its date: each person's "already read" is a cursor, so a backdated
// entry falls under everyone's cursor and is shown to nobody. Publishing means now; unpublishing
// resets to null.
//
// `backdated` is the deliberate exception: a retroactive entry, written for the public page, carries
// the date the novelty shipped, precisely so it appears as a thumbnail for nobody.
export function publishedAtFor(publish: boolean, existing: string | null, backdated?: string): string | null {
    if (!publish) return null
    if (backdated) return new Date(backdated).toISOString()
    return existing ?? new Date().toISOString()
}

const IMAGE_COLUMNS = ['image_url', 'image_dark_url', 'dialog_image_url', 'dialog_image_dark_url'] as const

export async function normalizeRowImages(supabase: SupabaseClient<Database>, row: Database['public']['Tables']['changelog_entries']['Insert']) {
    for (const column of IMAGE_COLUMNS) {
        const url = row[column]
        row[column] = url ? await normalizeChangelogImage(supabase, url) : null
    }
}

export async function pingChangelogRevalidate() {
    await revalidateLanding([CHANGELOG_PATH])
}

export async function upsertChangelogEntry(
    supabase: SupabaseClient<Database>,
    input: ChangelogEntryInput,
    { draftsOnly = false }: { draftsOnly?: boolean } = {},
): Promise<WriteResult> {
    const row = toRow(input)

    const { data: existing, error: readError } = await selectMaybeSingle(supabase, 'changelog_entries', ['id', 'published_at', 'level', 'audience'] as const, { slug: row.slug })
    if (readError) return { ok: false, status: 500, error: readError.message }
    const levelProblem = changelogLevelProblem(input, existing)
    if (levelProblem) return { ok: false, status: 400, error: levelProblem }
    // Saving a draft over a live slug would unpublish it.
    if (draftsOnly && existing?.published_at) return { ok: false, status: 409, error: 'This entry is already published, only an admin can change it' }

    await normalizeRowImages(supabase, row)

    const published_at = publishedAtFor(input.publish, existing?.published_at ?? null, input.published_at)
    const { data, error } = await supabase
        .from('changelog_entries')
        .upsert<Database['public']['Tables']['changelog_entries']['Insert']>({ ...row, published_at, updated_at: new Date().toISOString() }, { onConflict: 'slug' })
        .select()
        .single()
    if (error) return { ok: false, status: 500, error: error.message }

    // Translated once the answer has left: the What's new speaks the interface language of each person.
    after(() => translateChangelogEntryInBackground(supabase, data.id))
    await pingChangelogRevalidate()
    return { ok: true, slug: row.slug, entry: data }
}
