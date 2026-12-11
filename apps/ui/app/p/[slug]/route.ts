import { publishedOriginOf } from '@/lib/published/origin'
import { PUBLISHED_BUCKET } from '@/lib/services/publish'
import { loadPublished } from '@/lib/published/gate'
import { createClient } from '@/supabase/server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { readSettledUser } from '@/lib/auth/two-step/gate'

// The first links a coworker shared, before every link had its own host. Where a publish host is
// configured they all lead there, which checks the access. Without one (staging, a self-hosted app
// with no wildcard domain) there is no host to hold a gate's cookie: a public file opens through a
// short signed URL, and any other only for a signed-in member of its workspace.
export const dynamic = 'force-dynamic'

const SIGNED_URL_TTL_SECONDS = 60

async function isMember(workspaceId: number): Promise<boolean> {
    const user = await readSettledUser(await createClient())
    if (!user || user.is_anonymous) return false
    const { data: membership } = await selectMaybeSingle(createServiceRoleClient(), 'workspace_members', ['user_id'] as const, { user_id: user.id, workspace_id: workspaceId })
    return !!membership
}

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
    const { slug } = await params
    const entry = await loadPublished(slug)
    if (!entry) return new Response('Not found', { status: 404 })

    const origin = await publishedOriginOf(entry)
    if (origin) return Response.redirect(`${origin}/`, 302)

    if (entry.kind === 'site') return new Response('Not found', { status: 404 })
    if (entry.access !== 'public' && !(await isMember(entry.workspace_id))) return new Response('Not found', { status: 404 })

    const { data } = await createServiceRoleClient().storage.from(PUBLISHED_BUCKET).createSignedUrl(entry.storage_key, SIGNED_URL_TTL_SECONDS)
    return data?.signedUrl ? Response.redirect(data.signedUrl, 302) : new Response('Not found', { status: 404 })
}
