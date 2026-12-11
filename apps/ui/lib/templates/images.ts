import type { Database } from '@/app/api/database.types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { type PublicImageOptions, uploadPublicImage } from '@/lib/images/upload'

export const TEMPLATE_MEDIA_BUCKET = 'template-media'

export type TemplateImageFolder = 'gallery' | 'og'

// Covers are rendered in a plain <img>, so the stored file is exactly what the browser
// downloads. 1200 covers a card at 2x and doubles as the OG base (1200x630).
const TEMPLATE_IMAGE_OPTIONS: PublicImageOptions = { maxSize: 1200 }

export async function uploadTemplateImageBytes(
    supabase: SupabaseClient<Database>,
    bytes: ArrayBuffer | Uint8Array,
    folder: TemplateImageFolder,
    options?: PublicImageOptions,
): Promise<string> {
    return uploadPublicImage(supabase, bytes, TEMPLATE_MEDIA_BUCKET, folder, { ...TEMPLATE_IMAGE_OPTIONS, ...options })
}
