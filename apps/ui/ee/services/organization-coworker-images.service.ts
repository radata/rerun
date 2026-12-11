import type { SupabaseClient } from '@supabase/supabase-js'
import { COWORKER_IMAGE_LIMIT, parseCoworkerImageLibrary, type OrganizationCoworkerImage } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'
import { BRAND_ICON_ACCEPT } from '@/ee/components/organization/input'
import { AppError } from '@/lib/i18n/action-error'
import { uploadPublicImage, type ImageFile } from '@/lib/images/upload'
import { LOGO_MAX_BYTES } from '@/lib/workspace/logo-input'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>

const BUCKET = 'coworker-images'
// Three times the largest portrait, the coworker's card.
const SIDE = 256

// Where the Brand page puts a picture before the save that names it.
export const ORGANIZATION_IMAGE_FOLDERS = ['library'] as const
export type OrganizationImageFolder = (typeof ORGANIZATION_IMAGE_FOLDERS)[number]

// A picture hosted for this organization in that folder, and nothing else: what a save may name.
export function isHostedOrganizationImage(supabase: Client, organizationId: string, folder: OrganizationImageFolder, url: string): boolean {
    // Storage drops a trailing slash from a path: the prefix is read off a file of the folder.
    const prefix = supabase.storage.from(BUCKET).getPublicUrl(`${organizationId}/${folder}/x.webp`).data.publicUrl.slice(0, -'x.webp'.length)
    const rest = url.startsWith(prefix) ? url.slice(prefix.length) : ''
    return /^[\w-]+\.webp$/.test(rest)
}

// Cut to its centred square and stored in the organization's folder of the public bucket.
export async function hostCoworkerImage(supabase: Client, organizationId: string, folder: string, { bytes, type }: ImageFile): Promise<string> {
    if (!BRAND_ICON_ACCEPT.split(',').includes(type)) throw new AppError('chooseImage')
    if (bytes.byteLength > LOGO_MAX_BYTES) throw new AppError('imageTooLarge', { max: LOGO_MAX_BYTES / (1024 * 1024) })
    const { default: sharp } = await import('sharp')
    const read = await sharp(Buffer.from(bytes))
        .metadata()
        .catch(() => null)
    if (!read?.width || !read.height || !['png', 'jpeg', 'webp'].includes(read.format ?? '')) throw new AppError('imageUnreadable')
    return uploadPublicImage(supabase, bytes, BUCKET, `${organizationId}/${folder}`, { maxSize: SIDE, crop: 'square' })
}

export async function readCoworkerImageLibrary(supabase: Client, organizationId: string): Promise<OrganizationCoworkerImage[]> {
    const { data, error } = await selectMaybeSingle(supabase, 'organizations', ['coworker_images'] as const, { id: organizationId })
    if (error) throw new Error(`Could not read the coworker images of organization ${organizationId}: ${error.message}`)
    return parseCoworkerImageLibrary(data?.coworker_images)
}

export async function writeCoworkerImageLibrary(supabase: Client, organizationId: string, images: OrganizationCoworkerImage[]): Promise<void> {
    if (images.length > COWORKER_IMAGE_LIMIT) throw new AppError('coworkerImageLimit', { max: COWORKER_IMAGE_LIMIT })
    const { error } = await supabase.from('organizations').update<Database['public']['Tables']['organizations']['Update']>({ coworker_images: images }).eq('id', organizationId)
    if (error) throw new Error(error.message)
}

// The organization a workspace belongs to and the library its coworkers pick from; null for a
// workspace that answers to Rerun itself.
export async function coworkerImagesOfWorkspace(workspaceId: number): Promise<{ organizationId: string; images: OrganizationCoworkerImage[] } | null> {
    const supabase = createServiceRoleClient()
    const { data, error } = await selectMaybeSingle(supabase, 'workspaces', ['organization_id'] as const, { id: workspaceId })
    if (error) throw new Error(`Could not read the organization of workspace ${workspaceId}: ${error.message}`)
    if (!data?.organization_id) return null
    return { organizationId: data.organization_id, images: await readCoworkerImageLibrary(supabase, data.organization_id) }
}
