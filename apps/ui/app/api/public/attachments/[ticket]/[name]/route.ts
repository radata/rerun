import { getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import { readAttachmentTicketFromEnv } from '@/lib/apps/attachments'
import { fetchRawFile } from '@/lib/engine/client'
import { discardBody } from '@/lib/net/discard-body'
import { fileResponseHeaders } from '@/lib/files/content-type'
import { LinkupError, downloadAttachment } from '@/lib/apps/linkup/client'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

// The public link to a file somebody sent to a connected account, minted by the download tool and
// the wake payload, or to a file of the workspace a coworker sends through it, lent to the service
// for an hour. The ticket is the only key: signed, short-lived, and only while the account is still
// connected. Nothing is stored, every request streams the file again from Linkup or from the box.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 90

const GONE_STATUSES = ['deleted', 'needs_reconnect']

type Params = { params: Promise<{ ticket: string; name: string }> }

function fileName(segment: string): string {
    try {
        return decodeURIComponent(segment)
    } catch {
        return segment
    }
}

type Ticket = NonNullable<ReturnType<typeof readAttachmentTicketFromEnv>>

async function resolve(ticketToken: string): Promise<{ ok: true; ticket: Ticket; accountId: string; workspaceId: number } | { ok: false; refusal: Response }> {
    const ticket = readAttachmentTicketFromEnv(ticketToken)
    if (!ticket) return { ok: false, refusal: new Response('This link is invalid or has expired.', { status: 410 }) }
    const { data: connection } = await selectMaybeSingle(createServiceRoleClient(), 'app_connections', ['provider_account_id', 'status', 'workspace_id'] as const, { id: ticket.c })
    if (!connection?.provider_account_id || GONE_STATUSES.includes(connection.status)) return { ok: false, refusal: new Response('This account is no longer connected.', { status: 410 }) }
    return { ok: true, ticket, accountId: connection.provider_account_id, workspaceId: connection.workspace_id }
}

// The type is the sender's: a `facture.html` mailed by a stranger renders inline only if the type is
// one a browser shows without running anything, the rest downloads.
function fileHeaders(contentType: string, name: string, exp: number, size: number | null): Headers {
    const headers = new Headers({
        ...fileResponseHeaders(contentType, name),
        'Cache-Control': `private, max-age=${Math.max(0, Math.floor((exp - Date.now()) / 1000))}`,
        'X-Robots-Tag': 'noindex, nofollow',
    })
    if (size !== null) headers.set('Content-Length', String(size))
    return headers
}

// Answered from the ticket alone: an API probing the link before fetching it must not cost a download.
export async function HEAD(_req: Request, { params }: Params): Promise<Response> {
    const { ticket: token, name } = await params
    const resolved = await resolve(token)
    if (!resolved.ok) return new Response(null, { status: resolved.refusal.status })
    return new Response(null, { status: 200, headers: fileHeaders(resolved.ticket.t ?? 'application/octet-stream', fileName(name), resolved.ticket.exp, null) })
}

export async function GET(req: Request, { params }: Params): Promise<Response> {
    const { ticket: token, name } = await params
    const resolved = await resolve(token)
    if (!resolved.ok) return resolved.refusal
    const { ticket } = resolved
    if (ticket.f) return workspaceFile(resolved.workspaceId, ticket.f, fileName(name), ticket.exp)
    try {
        const file = await downloadAttachment(resolved.accountId, ticket.r, req.signal)
        return new Response(file.body, { status: 200, headers: fileHeaders(file.contentType, fileName(name), ticket.exp, file.size) })
    } catch (err) {
        if (err instanceof LinkupError && err.code === 'INVALID_PARAMS') return new Response('This file is no longer available.', { status: 404 })
        if (err instanceof LinkupError && (err.code === 'ACCOUNT_INACTIVE' || err.code === 'INVALID_ACCOUNT')) return new Response('This account is no longer connected.', { status: 410 })
        console.error('[attachments] download failed', err instanceof LinkupError ? `${err.code} ${err.message}` : err)
        return new Response('The file could not be fetched. Try again later.', { status: 502 })
    }
}

async function workspaceFile(workspaceId: number, file: { b: string; p: string }, name: string, exp: number): Promise<Response> {
    try {
        const res = await fetchRawFile(await getWorkspaceConnection(workspaceId), file.b, file.p)
        if (res.status === 404 || res.status === 400) {
            discardBody(res)
            return new Response('This file is no longer available.', { status: 404 })
        }
        if (!res.ok || !res.body) {
            discardBody(res)
            throw new Error(`the box answered ${res.status}`)
        }
        const size = Number(res.headers.get('Content-Length'))
        return new Response(res.body, { status: 200, headers: fileHeaders(res.headers.get('Content-Type') ?? 'application/octet-stream', name, exp, Number.isFinite(size) && size > 0 ? size : null) })
    } catch (err) {
        console.error('[attachments] workspace file failed', err instanceof Error ? err.message : err)
        return new Response('The file could not be fetched. Try again later.', { status: 502 })
    }
}
