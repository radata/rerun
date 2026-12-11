import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { COWORKER_IMAGE_LIMIT, normalizeHex, parseCoworkerImageLibrary, type OrganizationCoworkerImage } from '@rerun/contracts'
import { z } from 'zod'

import type { Database } from '@/app/api/database.types'
import { BRAND_ICON_ACCEPT, BRAND_ICON_MIN, brandProblems } from '@/ee/components/organization/input'
import type { BrandFields } from '@/ee/components/organization/types'
import { forgetOrganizationBrands } from '@/ee/services/organization-brand.service'
import { readOrganization, type OrganizationContext, type OrganizationRow } from '@/ee/services/organization-context.service'
import { isHostedOrganizationImage, type OrganizationImageFolder } from '@/ee/services/organization-coworker-images.service'
import { AppError } from '@/lib/i18n/action-error'
import { randomUuid } from '@/lib/random-uuid'
import { LOGO_MAX_BYTES } from '@/lib/workspace/logo-input'

type OrganizationUpdate = Database['public']['Tables']['organizations']['Update']

const ICON_BUCKET = 'organization-icons'
const IMMUTABLE_CACHE_CONTROL = '31536000'

export type OrganizationBrandSettings = { fields: BrandFields; iconUrl: string | null; coworkerImages: OrganizationCoworkerImage[] }

export function brandSettingsOf(organization: OrganizationRow): OrganizationBrandSettings {
    return {
        fields: {
            name: organization.name,
            color: organization.color ?? '',
            supportEmail: organization.support_email ?? '',
            docsUrl: organization.docs_url ?? '',
            termsUrl: organization.terms_url ?? '',
            privacyUrl: organization.privacy_url ?? '',
            billingUrl: organization.billing_url ?? '',
        },
        iconUrl: organization.icon_url,
        coworkerImages: parseCoworkerImageLibrary(organization.coworker_images),
    }
}

export async function loadOrganizationBrandSettings({ supabase, organization }: OrganizationContext): Promise<OrganizationBrandSettings> {
    const { data, error } = await readOrganization(supabase, organization.id)
    if (error || !data) throw new Error(error?.message ?? 'The organization could not be read')
    return brandSettingsOf(data)
}

function fieldsOf(formData: FormData): BrandFields {
    const text = (key: keyof BrandFields) => String(formData.get(key) ?? '').trim()
    return { name: text('name'), color: text('color'), supportEmail: text('supportEmail'), docsUrl: text('docsUrl'), termsUrl: text('termsUrl'), privacyUrl: text('privacyUrl'), billingUrl: text('billingUrl') }
}

// The library as the page left it: `coworkerImages` lists `{ id, name }` in order, an id of the saved
// library, or a new one with the `url` uploadOrganizationCoworkerImageAction hosted it at.
const libraryDraftSchema = z.array(z.object({ id: z.string().min(1).max(64), name: z.string().trim().max(40), url: z.string().max(500).optional() })).max(COWORKER_IMAGE_LIMIT)

function coworkerImagesOf({ supabase, organization }: OrganizationContext, formData: FormData): Pick<OrganizationUpdate, 'coworker_images'> {
    const hosted = (folder: OrganizationImageFolder, url: string) => {
        if (!isHostedOrganizationImage(supabase, organization.id, folder, url)) throw new AppError('invalidRequest')
        return url
    }
    const changes: Pick<OrganizationUpdate, 'coworker_images'> = {}
    const library = formData.get('coworkerImages')
    if (typeof library === 'string') {
        const saved = new Map(parseCoworkerImageLibrary(organization.coworker_images).map(image => [image.id, image]))
        changes.coworker_images = libraryDraftSchema.parse(JSON.parse(library)).flatMap(({ id, name, url }): OrganizationCoworkerImage[] => {
            const kept = saved.get(id)
            if (kept) return [{ ...kept, name }]
            return url ? [{ id: randomUuid(), name, url: hosted('library', url) }] : []
        })
    }
    return changes
}

// The fields of the page, `icon` when another one was picked, and the coworker images.
export async function updateOrganizationBrand(ctx: OrganizationContext, formData: FormData): Promise<void> {
    const icon = formData.get('icon')
    await saveOrganizationBrand(ctx, fieldsOf(formData), icon instanceof File ? icon : null, coworkerImagesOf(ctx, formData))
}

// Every field, an empty one cleared: what the console's page and the API both write.
export async function saveOrganizationBrand({ supabase, organization }: OrganizationContext, fields: BrandFields, icon: File | null = null, images: Pick<OrganizationUpdate, 'coworker_images'> = {}): Promise<void> {
    if (Object.keys(brandProblems(fields)).length > 0) throw new AppError('brandInvalid')

    const iconUrl = icon ? await hostIcon(supabase, organization.id, icon) : null
    const { error } = await supabase
        .from('organizations')
        .update<OrganizationUpdate>({
            name: fields.name,
            color: fields.color ? normalizeHex(fields.color) : null,
            support_email: fields.supportEmail || null,
            docs_url: fields.docsUrl || null,
            terms_url: fields.termsUrl || null,
            privacy_url: fields.privacyUrl || null,
            billing_url: fields.billingUrl || null,
            ...(iconUrl ? { icon_url: iconUrl } : {}),
            ...images,
        })
        .eq('id', organization.id)
    if (error) throw new Error(error.message)
    forgetOrganizationBrands()
}

// A PNG at the size of an installed app: what a mail client and a phone's home screen both draw.
async function hostIcon(supabase: SupabaseClient<Database>, organizationId: string, file: File): Promise<string> {
    if (!BRAND_ICON_ACCEPT.split(',').includes(file.type)) throw new AppError('chooseImage')
    if (file.size > LOGO_MAX_BYTES) throw new AppError('imageTooLarge', { max: LOGO_MAX_BYTES / (1024 * 1024) })
    const bytes = await drawIcon(new Uint8Array(await file.arrayBuffer()))

    await supabase.storage.createBucket(ICON_BUCKET, { public: true }).catch(() => {})
    const path = `${organizationId}/${randomUuid()}.png`
    const { error } = await supabase.storage.from(ICON_BUCKET).upload(path, bytes, { contentType: 'image/png', cacheControl: IMMUTABLE_CACHE_CONTROL })
    if (error) throw new Error(error.message)
    return supabase.storage.from(ICON_BUCKET).getPublicUrl(path).data.publicUrl
}

async function drawIcon(bytes: Uint8Array): Promise<Uint8Array> {
    const { default: sharp } = await import('sharp')
    const read = await sharp(Buffer.from(bytes)).metadata().catch(() => null)
    if (!read || !['png', 'jpeg', 'webp'].includes(read.format ?? '') || !read.width || !read.height) throw new AppError('imageUnreadable')
    if (read.width !== read.height) throw new AppError('brandIconNotSquare')
    if (read.width < BRAND_ICON_MIN) throw new AppError('brandIconTooSmall', { min: BRAND_ICON_MIN })
    const drawn = await sharp(Buffer.from(bytes))
        .rotate()
        .resize(BRAND_ICON_MIN, BRAND_ICON_MIN)
        .png()
        .toBuffer()
        .catch(() => null)
    if (!drawn) throw new AppError('imageUnreadable')
    return new Uint8Array(drawn)
}
