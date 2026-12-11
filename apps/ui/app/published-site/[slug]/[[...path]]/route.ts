import { isWhiteLabel } from '@rerun/contracts'
import { workspaceBrand } from '@/lib/brand/workspace'
import { callerIp } from '@/lib/auth/caller-ip'
import { isInlineSafeContentType, siteContentType, withUtf8Charset } from '@/lib/files/content-type'
import { cookieTtlMs, openAccessTicket } from '@/lib/published/access-ticket'
import { escapeHtml } from '@/lib/escape-html'
import { injectBadge } from '@/lib/published/badge'
import { answerDataRequest } from '@/lib/published/data-api'
import { injectDataClient } from '@/lib/published/data-client'
import { parseDataGrants } from '@/lib/published/data-grants'
import { claimPasswordTry, normalizedEmail, sendAccessCode, verifyAccessCode } from '@/lib/published/codes'
import {
    accessCookieHeader,
    clearAccessCookieHeaders,
    FRAMED_PARAM,
    frameAncestorsPolicy,
    GATE_EMAIL_PARAM,
    GATE_ERROR_PARAM,
    isHtmlContentType,
    isSecureRequest,
    loadPublished,
    loadWorkspaceBrand,
    mayOpenWithCookies,
    previewImageUrl,
    safeNextPath,
    type GateError,
    type PublishedEntry,
} from '@/lib/published/gate'
import { localPublishHost, rendersAsPage } from '@/lib/published/host'
import { publishedSlugOfHost } from '@/lib/brand/site'
import { requestHost } from '@/lib/request-host'
import { injectPreviewMeta } from '@/lib/published/meta'
import { publishedOgImage } from '@/lib/published/og-image'
import { verifyPassword } from '@/lib/published/password'
import { resolveSitePath, siteObjectKey } from '@/lib/published/site-path'
import { PUBLISHED_BUCKET } from '@/lib/services/publish'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { getTranslations } from 'next-intl/server'

// What `<slug>.rerun.site` serves, reached only through the host rewrite in proxy.ts: the site's
// files once the visitor may open the link, and the reserved `/__rerun/` paths (the gate's forms,
// the raw file, the preview image). The bytes live in the private `published` bucket and only
// ever leave it through here, after the same access check the proxy made.
export const dynamic = 'force-dynamic'

const BASE_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Robots-Tag': 'noindex',
}

const SIGNED_URL_TTL_SECONDS = 60
const OG_CACHE_CONTROL = 'public, max-age=300'

type Params = { params: Promise<{ slug: string; path?: string[] }> }

async function notFound(): Promise<Response> {
    const t = await getTranslations('publicPages.publishedSite')
    return new Response(t('notFound'), { status: 404, headers: { ...BASE_HEADERS, 'Cache-Control': 'no-store' } })
}

function isStreamedMedia(contentType: string): boolean {
    return contentType.startsWith('video/') || contentType.startsWith('audio/')
}

// The proxy only lets a page through on its own host (publishedHost), so the host asked is the page's.
function originOf(request: Request): string {
    const host = requestHost(request.headers)
    return host ? `${isSecureRequest(request) ? 'https' : 'http'}://${host}` : new URL(request.url).origin
}

function seeOther(location: string, ...cookies: string[]): Response {
    const headers = new Headers({ ...BASE_HEADERS, Location: location, 'Cache-Control': 'no-store' })
    for (const cookie of cookies) headers.append('Set-Cookie', cookie)
    return new Response(null, { status: 303, headers })
}

function backToGate(request: Request, next: string, params: { error?: GateError; email?: string }): Response {
    const url = new URL(next, originOf(request))
    if (params.error) url.searchParams.set(GATE_ERROR_PARAM, params.error)
    if (params.email) url.searchParams.set(GATE_EMAIL_PARAM, params.email)
    return seeOther(url.toString())
}

function intoPage(request: Request, next: string, entry: PublishedEntry, grant: 'member' | 'password' | 'invite' | 'shot', sub: string): Response {
    const secure = isSecureRequest(request)
    const cookie = accessCookieHeader(entry, grant, sub, secure, Math.floor(cookieTtlMs(grant) / 1000))
    return seeOther(new URL(next, originOf(request)).toString(), cookie)
}

async function signedUrl(key: string): Promise<string | null> {
    const { data } = await createServiceRoleClient().storage.from(PUBLISHED_BUCKET).createSignedUrl(key, SIGNED_URL_TTL_SECONDS)
    return data?.signedUrl ?? null
}

const RELAYED_MEDIA_HEADERS = ['Content-Length', 'Content-Range', 'Accept-Ranges'] as const

// A player asks for byte ranges as it plays, seeks and resumes, sometimes minutes apart. Each range
// comes through here and passes the access check again, then goes to Storage with a fresh signed
// URL: a redirect would hand the player a URL that dies a minute later and freezes the playback.
async function streamMedia(entry: PublishedEntry, request: Request, key: string, contentType: string): Promise<Response> {
    const url = await signedUrl(key)
    if (!url) return notFound()
    const range = request.headers.get('range')
    const upstream = await fetch(url, { headers: range ? { Range: range } : undefined })
    if (!upstream.ok || !upstream.body) return upstream.status === 416 ? new Response(null, { status: 416, headers: BASE_HEADERS }) : notFound()

    const headers = new Headers({
        ...BASE_HEADERS,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': entry.access === 'public' ? 'public, max-age=300' : 'private, max-age=300',
    })
    for (const name of RELAYED_MEDIA_HEADERS) {
        const value = upstream.headers.get(name)
        if (value) headers.set(name, value)
    }
    return new Response(upstream.body, { status: upstream.status, headers })
}

async function previewMetaFor(entry: PublishedEntry, request: Request) {
    const [brand, { data: agent }, t] = await Promise.all([
        loadWorkspaceBrand(entry.workspace_id),
        selectMaybeSingle(createServiceRoleClient(), 'agents', ['name'] as const, { id: entry.agent_id }),
        getTranslations('publicPages.publishedView'),
    ])
    return {
        title: entry.title ?? t('untitled'),
        description: agent?.name ? t('publishedBy', { agent: agent.name, workspace: brand.name }) : t('publishedByUnknown', { workspace: brand.name }),
        image: previewImageUrl(entry, originOf(request)),
        url: `${originOf(request)}/`,
    }
}

// Passed on as Storage sends it: a file loaded whole for each request is memory the app's server
// shares with everything else it runs, 25 MB at a time for the largest ones.
async function streamObject(key: string, headers: Record<string, string>): Promise<Response> {
    const { data: stream } = await createServiceRoleClient().storage.from(PUBLISHED_BUCKET).download(key).asStream()
    if (!stream) return notFound()
    return new Response(stream, { headers })
}

async function serveObject(entry: PublishedEntry, request: Request, key: string, contentType: string): Promise<Response> {
    if (isStreamedMedia(contentType)) return streamMedia(entry, request, key, contentType)

    const html = isHtmlContentType(contentType)
    // A page answers fresh every time: who may open it can change from one request to the next.
    const cacheControl = html ? 'private, no-cache' : entry.access === 'public' ? 'public, max-age=300' : 'private, max-age=300'
    const headers = { ...BASE_HEADERS, 'Content-Type': contentType, 'Cache-Control': cacheControl }
    if (!html) return streamObject(key, headers)

    // A page is read whole: the badge, the data client and the preview are written into it.
    const { data: blob } = await createServiceRoleClient().storage.from(PUBLISHED_BUCKET).download(key)
    if (!blob) return notFound()
    const source = await blob.text()
    let page = isWhiteLabel(await workspaceBrand(entry.workspace_id)) ? source : injectBadge(source, entry.slug)
    if (parseDataGrants(entry.data_tables).length > 0) page = injectDataClient(page)
    if (entry.access === 'public') page = injectPreviewMeta(page, await previewMetaFor(entry, request))
    return new Response(page, { headers })
}

async function serveContent(entry: PublishedEntry, request: Request, path: string[]): Promise<Response> {
    if (entry.kind === 'site') {
        const files = entry.files ?? []
        const index = resolveSitePath(path, files)
        if (index === null) return notFound()
        return serveObject(entry, request, siteObjectKey(entry.storage_key, index), siteContentType(files[index]))
    }
    if (path.length > 0) return notFound()
    return serveObject(entry, request, entry.storage_key, withUtf8Charset(entry.content_type))
}

function fileNameOf(path: string): string {
    return path.split(/[\\/]/).pop() || 'file'
}

function contentDisposition(name: string): string {
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

// The viewer's own fetches (pdf.js above all) stay on this origin: a redirect to Storage would make
// them cross-origin.
async function serveRaw(entry: PublishedEntry, request: Request): Promise<Response> {
    if (entry.kind === 'site') return notFound()
    const name = fileNameOf(entry.source_path)
    const download = new URL(request.url).searchParams.has('download')
    const contentType = withUtf8Charset(entry.content_type)

    if (!download && isStreamedMedia(contentType)) return streamMedia(entry, request, entry.storage_key, contentType)

    // Served from the page's own origin, so a file a browser would run scripts in (HTML, SVG) only
    // ever comes down as an attachment, never as a document of this host.
    const attachment = download || !isInlineSafeContentType(contentType)
    const headers: Record<string, string> = {
        ...BASE_HEADERS,
        'Content-Type': attachment ? 'application/octet-stream' : contentType,
        'Cache-Control': entry.access === 'public' ? 'public, max-age=300' : 'private, max-age=300',
    }
    if (attachment) headers['Content-Disposition'] = contentDisposition(name)
    return streamObject(entry.storage_key, headers)
}

async function thumbnailDataUrl(key: string | null): Promise<string | null> {
    if (!key) return null
    const { data } = await createServiceRoleClient().storage.from(PUBLISHED_BUCKET).download(key)
    if (!data) return null
    return `data:${data.type || 'image/png'};base64,${Buffer.from(await data.arrayBuffer()).toString('base64')}`
}

// Satori only draws raster images it can fetch: a workspace logo is re-encoded to PNG, and left out
// when that fails.
async function logoDataUrl(url: string | null): Promise<string | null> {
    if (!url) return null
    try {
        const res = await fetch(url)
        if (!res.ok) return null
        const { default: sharp } = await import('sharp')
        const png = await sharp(Buffer.from(await res.arrayBuffer())).resize(80, 80, { fit: 'cover' }).png().toBuffer()
        return `data:image/png;base64,${png.toString('base64')}`
    } catch {
        return null
    }
}

async function serveOgImage(entry: PublishedEntry): Promise<Response> {
    const locked = entry.access !== 'public'
    const [brand, product, { data: agent }, thumbnail, t] = await Promise.all([
        loadWorkspaceBrand(entry.workspace_id),
        workspaceBrand(entry.workspace_id),
        selectMaybeSingle(createServiceRoleClient(), 'agents', ['name'] as const, { id: entry.agent_id }),
        locked ? null : thumbnailDataUrl(entry.thumbnail_key),
        getTranslations('publicPages.publishedView'),
    ])
    const image = await publishedOgImage({
        locked,
        title: entry.title ?? t('untitled'),
        workspaceName: brand.name,
        workspaceIconUrl: await logoDataUrl(brand.iconUrl),
        coworkerName: agent?.name ?? null,
        thumbnailDataUrl: thumbnail,
        unsigned: isWhiteLabel(product),
    })
    const headers = new Headers(image.headers)
    headers.set('Cache-Control', OG_CACHE_CONTROL)
    return new Response(image.body, { status: 200, headers })
}

// Shown inside the app, the page takes its cookie on a page of its own rather than on a redirect:
// Safari drops a partitioned cookie set in the middle of a chain of cross-site redirects. A ticket
// refused there gets the same page and no cookie, never a redirect: desktop builds shipped before
// the fix of RER-948 hand a frame's redirect to the system's browser, and the chat reloads its
// frames with tickets long run out.
async function intoFramedPage(entry: PublishedEntry, request: Request, next: string, cookie: string | null): Promise<Response> {
    const location = new URL(next, originOf(request)).toString()
    const headers = new Headers({ ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    if (cookie) headers.append('Set-Cookie', cookie)
    const framing = await frameAncestorsPolicy(entry)
    if (framing) headers.set('Content-Security-Policy', framing)
    const target = escapeHtml(location)
    return new Response(`<!doctype html><meta http-equiv="refresh" content="0;url=${target}"><a href="${target}">${escapeHtml(entry.title ?? entry.slug)}</a>`, { headers })
}

// A member's round trip through the app, or the capture service, lands here with a ticket minted a
// minute ago for this link and this access version, and leaves with the cookie.
async function redeemTicket(entry: PublishedEntry, request: Request): Promise<Response> {
    const url = new URL(request.url)
    const next = safeNextPath(url.searchParams.get('next'))
    const ticket = openAccessTicket(url.searchParams.get('ticket'), entry.slug)
    const framed = url.searchParams.get(FRAMED_PARAM) === '1'
    if (!ticket || ticket.v !== entry.access_version) return framed ? intoFramedPage(entry, request, next, null) : seeOther(new URL(next, originOf(request)).toString())
    const secureContext = isSecureRequest(request) || localPublishHost() !== null
    if (framed && ticket.grant === 'member' && secureContext) {
        const cookie = accessCookieHeader(entry, ticket.grant, ticket.sub, isSecureRequest(request), Math.floor(cookieTtlMs(ticket.grant) / 1000), true)
        return intoFramedPage(entry, request, next, cookie)
    }
    return intoPage(request, next, entry, ticket.grant, ticket.sub)
}

async function formOf(request: Request): Promise<FormData | null> {
    try {
        return await request.formData()
    } catch {
        return null
    }
}

async function checkPassword(entry: PublishedEntry, request: Request): Promise<Response> {
    const form = await formOf(request)
    const next = safeNextPath(form?.get('next')?.toString())
    if (entry.access !== 'password') return seeOther(new URL(next, originOf(request)).toString())
    if (!(await claimPasswordTry(entry.slug, callerIp(request.headers)))) return backToGate(request, next, { error: 'limited' })
    const password = form?.get('password')?.toString() ?? ''
    if (!(await verifyPassword(password, entry.password_hash))) return backToGate(request, next, { error: 'password' })
    return intoPage(request, next, entry, 'password', 'password')
}

async function sendCode(entry: PublishedEntry, request: Request): Promise<Response> {
    const form = await formOf(request)
    const next = safeNextPath(form?.get('next')?.toString())
    const email = normalizedEmail(form?.get('email')?.toString())
    if (!email) return backToGate(request, next, { error: 'email' })
    const outcome = await sendAccessCode(entry, email, callerIp(request.headers))
    return backToGate(request, next, { email, error: outcome === 'limited' ? 'limited' : undefined })
}

async function checkCode(entry: PublishedEntry, request: Request): Promise<Response> {
    const form = await formOf(request)
    const next = safeNextPath(form?.get('next')?.toString())
    const email = normalizedEmail(form?.get('email')?.toString())
    if (!email) return backToGate(request, next, { error: 'email' })
    const outcome = await verifyAccessCode(entry, email, form?.get('code')?.toString() ?? '', callerIp(request.headers))
    if (outcome !== 'ok') return backToGate(request, next, { email, error: outcome === 'limited' ? 'limited' : 'code' })
    return intoPage(request, next, entry, 'invite', email)
}

// Reachable on the app host by its internal path too, where agent HTML must never run.
async function resolve(request: Request, { params }: Params): Promise<{ entry: PublishedEntry | null; slug: string; path: string[] } | null> {
    const { slug, path = [] } = await params
    if ((await publishedSlugOfHost(requestHost(request.headers))) !== slug) return null
    return { entry: await loadPublished(slug), slug, path }
}

function reserved(path: string[]): string | null {
    return path[0] === '__rerun' ? path.slice(1).join('/') : null
}

function isDataPath(path: string[]): boolean {
    return path[0] === '__rerun' && path[1] === 'data'
}

function mayOpenRequest(entry: PublishedEntry, request: Request): boolean {
    return mayOpenWithCookies(entry, request.headers.get('cookie'), isSecureRequest(request))
}

// Only a page or a site runs the script that reads its tables: any other file has no data to serve.
async function answerData(entry: PublishedEntry, request: Request, path: string[]): Promise<Response> {
    if (!rendersAsPage(entry.kind, entry.content_type) || !mayOpenRequest(entry, request)) return notFound()
    return answerDataRequest(entry, request, path.slice(2), originOf(request))
}

export async function GET(request: Request, context: Params): Promise<Response> {
    const target = await resolve(request, context)
    if (!target) return notFound()
    const { entry, path } = target
    const action = reserved(path)

    if (action === 'logout') return seeOther(new URL('/', originOf(request)).toString(), ...clearAccessCookieHeaders(isSecureRequest(request)))
    if (!entry) return notFound()
    if (action === 'og.png') return serveOgImage(entry)
    if (action === 'auth') return redeemTicket(entry, request)

    if (isDataPath(path)) return answerData(entry, request, path)
    if (!mayOpenRequest(entry, request)) return notFound()
    if (action === 'raw') return serveRaw(entry, request)
    if (action !== null) return notFound()
    return serveContent(entry, request, path)
}

export async function POST(request: Request, context: Params): Promise<Response> {
    const target = await resolve(request, context)
    if (!target?.entry) return notFound()
    if (isDataPath(target.path)) return answerData(target.entry, request, target.path)
    switch (reserved(target.path)) {
        case 'password':
            return checkPassword(target.entry, request)
        case 'code/send':
            return sendCode(target.entry, request)
        case 'code/verify':
            return checkCode(target.entry, request)
        default:
            return notFound()
    }
}

export async function PATCH(request: Request, context: Params): Promise<Response> {
    const target = await resolve(request, context)
    if (!target?.entry || !isDataPath(target.path)) return notFound()
    return answerData(target.entry, request, target.path)
}
