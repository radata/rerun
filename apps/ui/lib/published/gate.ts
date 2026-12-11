import { internalPath } from '@/lib/auth/internal-path'
import 'server-only'
import type { Database } from '@/app/api/database.types'
import { APP_URL } from '@/lib/app-url'
import { organizationRootDomain } from '@/lib/brand/root-domain'
import { workspaceAppUrl, workspaceBrand, workspaceStableUrl } from '@/lib/brand/workspace'
import { isPublishedAccess, type PublishedAccess } from '@/lib/published/access'
import { mintAccessCookie, mintAccessTicket, openAccessCookie, type AccessClaims, type AccessGrant } from '@/lib/published/access-ticket'
import { localPublishHost } from '@/lib/published/host'
import { publishedOriginOf } from '@/lib/published/origin'
import { resolveSitePath } from '@/lib/published/site-path'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

// Everything `<slug>.rerun.site` decides before it serves a byte: which link the host names, whether
// the visitor may open it, and what they see when they may not (the gate) or when the link is a
// single file a browser would only download (the viewer).

export const PUBLISHED_GATE_ROUTE = '/published-gate'
export const PUBLISHED_VIEW_ROUTE = '/published-view'
export { PUBLISHED_PAGE_MARKER } from '@/lib/published/marker'

// The paths a published host keeps for itself, out of any site's reach: a site file can never be
// named `__rerun`, since a published folder skips nothing but dotfiles.
export const RESERVED_PREFIX = '/__rerun/'

export const GATE_ERROR_PARAM = 'rr_error'
export const GATE_EMAIL_PARAM = 'rr_email'
export type GateError = 'password' | 'code' | 'limited' | 'email'

const PUBLISHED_ENTRY_COLUMNS = ['id', 'slug', 'workspace_id', 'agent_id', 'source_path', 'kind', 'content_type', 'size', 'storage_key', 'files', 'title', 'access', 'invited', 'password_hash', 'access_version', 'thumbnail_key', 'updated_at', 'data_tables'] as const

type Row = Pick<Database['public']['Tables']['published_files']['Row'], (typeof PUBLISHED_ENTRY_COLUMNS)[number]>
export type PublishedEntry = Omit<Row, 'access'> & { access: PublishedAccess }

export async function loadPublished(slug: string): Promise<PublishedEntry | null> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'published_files', PUBLISHED_ENTRY_COLUMNS, { slug })
    if (!data) return null
    // A value the check constraint rules out reads as the narrowest access, never the widest.
    return { ...data, access: isPublishedAccess(data.access) ? data.access : 'workspace' }
}

export type WorkspaceBrand = { name: string; iconUrl: string | null }

export async function loadWorkspaceBrand(workspaceId: number): Promise<WorkspaceBrand> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'workspaces', ['name', 'icon_url'] as const, { id: workspaceId })
    return { name: data?.name ?? (await workspaceBrand(workspaceId)).name, iconUrl: data?.icon_url ?? null }
}

export function isHtmlContentType(contentType: string): boolean {
    return contentType.startsWith('text/html')
}

// A page or a site renders itself. Any other single file opens in the viewer at the root of its host.
export function opensInViewer(entry: Pick<PublishedEntry, 'kind' | 'content_type'>): boolean {
    return entry.kind !== 'site' && !isHtmlContentType(entry.content_type)
}

// On a secure origin the cookie takes the `__Host-` prefix, which pins it to this host and path `/`
// whatever a page's script tries. Plain-HTTP dev hosts (`<slug>.localhost`) cannot carry it.
function accessCookieName(secure: boolean): string {
    return secure ? '__Host-rr_access' : 'rr_access'
}

export function isSecureRequest(request: Request): boolean {
    const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0].trim()
    return (forwarded ?? new URL(request.url).protocol.replace(':', '')) === 'https'
}

// A page opened in a tab and the same page shown in the chat's frame each hold a cookie of that name:
// the frame's lives in the app's partition. A browser that lets both through sends both.
function readAccessCookies(cookieHeader: string | null, secure: boolean): string[] {
    const name = accessCookieName(secure)
    const values: string[] = []
    for (const part of (cookieHeader ?? '').split(';')) {
        const [key, ...value] = part.trim().split('=')
        if (key === name) values.push(value.join('='))
    }
    return values
}

export function mayOpenWithCookies(entry: Pick<PublishedEntry, 'slug' | 'access' | 'access_version'>, cookieHeader: string | null, secure: boolean): boolean {
    if (entry.access === 'public') return true
    return readAccessCookies(cookieHeader, secure).some(cookie => mayOpen(entry, cookie))
}

export function grantFor(entry: Pick<PublishedEntry, 'slug' | 'access' | 'access_version'>, cookie: string | null): AccessClaims | null {
    const claims = openAccessCookie(cookie, entry.slug)
    return claims && claims.v === entry.access_version ? claims : null
}

// Members pass whatever the mode: a link is always open to the workspace that published it.
function mayOpen(entry: Pick<PublishedEntry, 'slug' | 'access' | 'access_version'>, cookie: string | null): boolean {
    if (entry.access === 'public') return true
    const grant = grantFor(entry, cookie)
    if (!grant) return false
    if (grant.grant === 'member' || grant.grant === 'shot') return true
    if (entry.access === 'password') return grant.grant === 'password'
    if (entry.access === 'invited') return grant.grant === 'invite'
    return false
}

// `framed`: the page is shown inside the app, whose site is not this one. A `Lax` cookie never reaches
// a frame of another site, so that one is `None` and `Partitioned`: kept under the app's site only, it
// opens nothing for another site that would frame the same page.
// A dev host (`<slug>.localhost`) is a secure context too: it takes the `Secure` a partitioned cookie needs.
function cookieAttributes(secure: boolean, framed: boolean): string[] {
    if (framed) return ['HttpOnly', 'SameSite=None', 'Secure', 'Partitioned']
    return ['HttpOnly', 'SameSite=Lax', ...(secure ? ['Secure'] : [])]
}

export function accessCookieHeader(entry: Pick<PublishedEntry, 'slug' | 'access_version'>, grant: AccessGrant, sub: string, secure: boolean, maxAgeSeconds: number, framed = false): string {
    const value = mintAccessCookie({ slug: entry.slug, v: entry.access_version, grant, sub })
    return [`${accessCookieName(secure)}=${value}`, 'Path=/', `Max-Age=${maxAgeSeconds}`, ...cookieAttributes(secure, framed)].join('; ')
}

export function clearAccessCookieHeaders(secure: boolean): string[] {
    const clear = (framed: boolean) => [`${accessCookieName(secure)}=`, 'Path=/', 'Max-Age=0', ...cookieAttributes(secure, framed)].join('; ')
    return [clear(false), clear(true)]
}

export const FRAMED_PARAM = 'frame'

// Where a member opens a page: its host, with a one-minute ticket it trades for its cookie. `framed`:
// the page is shown inside the app (the chat), whose site is not the page's, and its cookie has to be
// one a frame may carry. Null where pages have no host of their own.
export async function memberTicketUrl(entry: Pick<PublishedEntry, 'slug' | 'access_version' | 'workspace_id'>, userId: string, options: { next?: string; framed?: boolean } = {}): Promise<string | null> {
    const origin = await publishedOriginOf(entry)
    if (!origin) return null
    const params = new URLSearchParams({ ticket: mintAccessTicket({ slug: entry.slug, v: entry.access_version, grant: 'member', sub: userId }) })
    if (options.next && options.next !== '/') params.set('next', options.next)
    if (options.framed) params.set(FRAMED_PARAM, '1')
    return `${origin}/__rerun/auth?${params.toString()}`
}

// Who may show a protected page inside a frame: the app its workspace opens, nothing else. A public
// page stays free to frame, as anyone may already embed it on their own site.
export async function frameAncestorsPolicy(entry: Pick<PublishedEntry, 'access' | 'workspace_id'>): Promise<string | null> {
    if (entry.access === 'public') return null
    const origins = new Set([APP_URL])
    if (organizationRootDomain()) {
        origins.add(await workspaceAppUrl(entry.workspace_id))
        const stable = await workspaceStableUrl(entry.workspace_id)
        if (stable) origins.add(stable)
    }
    const devHost = localPublishHost()
    if (devHost) origins.add(`http://${devHost}`)
    return `frame-ancestors 'self' ${[...origins].map(origin => new URL(origin).origin).join(' ')}`
}

// Only a path on the same host, so a gate can never be turned into a redirect to anywhere else.
export function safeNextPath(raw: string | null | undefined): string {
    const path = internalPath(raw, '/')
    return path.startsWith(RESERVED_PREFIX) ? '/' : path
}

export function siteFileExists(entry: Pick<PublishedEntry, 'kind' | 'files'>, pathname: string): boolean {
    if (entry.kind !== 'site') return false
    const segments = pathname
        .split('/')
        .filter(Boolean)
        .map(segment => decodeURIComponent(segment))
    return resolveSitePath(segments, entry.files ?? []) !== null
}

export type GateKind = 'password' | 'invited' | 'workspace'

// The preview card's address names the state it was drawn for, so a crawler that cached the card of
// a public link fetches a fresh one once the link is protected, and the other way round.
export function previewImageUrl(entry: Pick<PublishedEntry, 'access_version' | 'updated_at'>, origin: string): string {
    return `${origin}/__rerun/og.png?v=${entry.access_version}-${Date.parse(entry.updated_at)}`
}
