import { after } from 'next/server'

import { FOREMAN_AGENT_ID, isRecord, SERVICE_INSTANCE_ID_RE, serviceRegistryKey } from '@rerun/contracts'
import { loadManifest } from '@/app/api/_services/services.service'
import { alertLostVaultEntry } from '@/app/api/_services/vault-alert.service'
import { authenticateEngineToken, getWorkspaceConnection, type AuthenticatedWorkspace } from '@/app/api/_services/workspace-engine.service'
import { ComposioApiError, type ComposioProject, authConfigIdFor, composioUserId, deleteConnectedAccount, executeTool, getConnectedAccount, listToolkitTools, uploadComposioFile, type ComposioExecuteResult } from '@/lib/composio/client'
import { composioProjectOf, connectionProject, forgetConnectionProject } from '@/lib/composio/project'
import { missingRequestedScopes } from '@/lib/composio/connected-account'
import { resolveFileArgs, withFilePaths, type ComposioFile } from '@/lib/composio/files'
import { GMAIL_LIST_SEND_AS, requestedGmailSender, unverifiedSenderMessage } from '@/lib/composio/gmail-sender'
import { BoxFileRefusal, findBoxFile } from '@/lib/files/box-file'
import { discardBody } from '@/lib/net/discard-body'
import { readRegistry, upsertRegistryEntry } from '@/lib/services/registry'
import { getVaultItem, patchVaultItem } from '@/lib/engine/vault-client'
import { composioVaultUserId } from '@/lib/vault/composio'
import type { VaultItemSummary } from '@rerun/contracts'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

// A Composio service's MCP server, hosted by the UI — sibling of /api/mcp/managed/<provider>,
// but the third-party token never exists on our side at all: Composio holds it, and every
// tools/call is forwarded to Composio scoped by a per-agent user_id.
//
// Auth model: the engine authenticates via `x-rerun-key` (its RERUN_API_KEY → space), and
// `x-rerun-agent` (the ENGINE agent id) is resolved to the Supabase agent WITHIN that workspace —
// so the user_id is derived server-side and a box can never reach another workspace's
// connections, even with a forged header. The COMPOSIO_API_KEY stays on this server.
// An extra account of the app is compiled with `x-rerun-instance: <instanceId>`, which picks its
// own user_id, so each account of one coworker reaches its own connected account.
export const dynamic = 'force-dynamic'

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07']
const DEFAULT_PROTOCOL_VERSION = '2025-06-18'

function rpcResult(id: unknown, result: unknown): Response {
    return Response.json({ jsonrpc: '2.0', id, result })
}

function rpcError(id: unknown, code: number, message: string): Response {
    return Response.json({ jsonrpc: '2.0', id, error: { code, message } })
}

function toolError(id: unknown, message: string): Response {
    return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true })
}

// Composio can answer a failed call with an empty `error`, the provider's status left in `data`:
// Reddit's 429s come back that way (RER-959).
function toolFailureMessage(name: string, failedData: unknown): string {
    const data = isRecord(failedData) ? failedData : {}
    const status = typeof data.status_code === 'number' ? data.status_code : undefined
    if (status === 429) return `${name} is rate limiting requests (HTTP 429). Wait a few minutes, then retry with fewer calls at once.`
    const detail = [data.message, data.http_error]
        .find((value): value is string => typeof value === 'string' && value.length > 0)
        // http_error quotes the provider's full URL, whose path or query string can carry an API key.
        ?.replace(/(https?:\/\/[^\s/?#]+)\S*/g, '$1')
    if (status === undefined && !detail) return `${name} failed without giving a reason.`
    return `${name} answered${status === undefined ? '' : ` HTTP ${status}`}${detail ? `: ${detail}` : ''}`
}

function isNotConnectedError(message: string): boolean {
    return /connected account|no connection|not connected|inactive|expired/i.test(message)
}

// A coworker gets the app's tools as soon as it is installed, before the user connects the account
// behind it, so "not connected" is more often a first connection than a lost one: only an active
// entry was ever connected. That one goes back to needs_auth, so the Services tab shows Reconnect
// instead of a silently broken connector. Failures are logged, never surfaced to the agent.
async function settleNotConnected(workspaceId: number, engineAgentId: string, key: string): Promise<'never' | 'lost'> {
    try {
        const conn = await getWorkspaceConnection(workspaceId)
        const entry = (await readRegistry(conn, engineAgentId)).services[key]
        if (!entry?.composio || entry.status !== 'active') return 'never'
        const composio = { toolkit: entry.composio.toolkit, serverName: entry.composio.serverName }
        await upsertRegistryEntry(conn, engineAgentId, key, { ...entry, status: 'needs_auth', composio })
        return 'lost'
    } catch (err) {
        console.warn(`[composio:${key}] could not read or flag the registry entry:`, err instanceof Error ? err.message : err)
        return 'never'
    }
}

function notConnectedMessage(name: string, slug: string, connection: 'never' | 'lost'): string {
    const situation = connection === 'never' ? `${name} is not connected yet.` : `${name}'s connection expired or was revoked.`
    return `${situation} Call suggest_service with slug "${slug}" so the user gets a Connect card, then end your turn.`
}

// suggest_service only knows catalog slugs, so the agent is pointed at the app, not the account.
async function notConnectedResponse(id: unknown, ctx: { workspaceId: number; engineAgentId: string; slug: string; instanceId?: string; name: string; tool: string; rawMessage: string }): Promise<Response> {
    const key = serviceRegistryKey(ctx.slug, ctx.instanceId)
    const connection = await settleNotConnected(ctx.workspaceId, ctx.engineAgentId, key)
    console.warn(`[composio:${key}] tools/call ${ctx.tool}: not connected (${connection}):`, ctx.rawMessage)
    return toolError(id, notConnectedMessage(ctx.name, ctx.slug, connection))
}

function isMissingPermissionError(message: string): boolean {
    return /ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(message)
}

function missingPermissionMessage(name: string, slug: string): string {
    return `${name} is connected without every permission it needs. Call suggest_service with slug "${slug}" so the user gets a Connect card, tell them to tick every box on Google's screen, then end your turn.`
}

// A 403 on a scope only sends the user back to sign in when signing in again can fix it: the account
// is the caller's own, of this app, and lacks a permission the app asks for. A tool wanting one the
// app never asks for would otherwise loop through Connect forever.
async function lacksRequestedScopes(connectedAccountId: string, ctx: MissingPermissionContext): Promise<boolean> {
    if (!ctx.authConfigId) return false
    const account = await getConnectedAccount(ctx.project, connectedAccountId)
    if (account.userId !== ctx.userId || account.toolkit !== ctx.toolkit) return false
    return (await missingRequestedScopes(ctx.project, account, ctx.authConfigId)).length > 0
}

type MissingPermissionContext = { workspaceId: number; engineAgentId: string; key: string; userId: string; toolkit: string; project: ComposioProject; authConfigId: string | undefined; vaultItem: VaultItemSummary | null }

// A connection made with a box left unticked on Google's consent screen, before the sign-in checked
// what Google granted. The coworker's partial account is deleted, since a reconnect does not revoke
// the account it replaces; a Vault entry's goes when it is reconnected, so until then every call
// through it, already flagged or not, gets the same answer.
async function settleMissingPermission(ctx: MissingPermissionContext): Promise<boolean> {
    try {
        const conn = await getWorkspaceConnection(ctx.workspaceId)
        if (ctx.vaultItem) {
            const accountId = ctx.vaultItem.composio?.connectedAccountId
            if (!accountId || !(await lacksRequestedScopes(accountId, ctx))) return false
            if (ctx.vaultItem.status === 'active') {
                await patchVaultItem(conn, ctx.vaultItem.id, { status: 'needs_auth' })
                alertLost(ctx, ctx.vaultItem.id)
            }
            return true
        }
        const entry = (await readRegistry(conn, ctx.engineAgentId)).services[ctx.key]
        const accountId = entry?.composio?.connectedAccountId
        if (!entry?.composio || entry.status !== 'active' || !accountId || !(await lacksRequestedScopes(accountId, ctx))) return false
        await deleteConnectedAccount(ctx.project, accountId).catch(err => console.warn(`[composio:${ctx.key}] partial account ${accountId} left at Composio:`, err instanceof Error ? err.message : err))
        const composio = { toolkit: entry.composio.toolkit, serverName: entry.composio.serverName }
        await upsertRegistryEntry(conn, ctx.engineAgentId, ctx.key, { ...entry, status: 'needs_auth', composio })
        return true
    } catch (err) {
        console.warn(`[composio:${ctx.key}] could not check or flag a connection missing a permission:`, err instanceof Error ? err.message : err)
        return false
    }
}

// The entry behind a server of the Vault, read off the box of the authenticated workspace: the right
// app, and held by the coworker calling.
async function vaultEntryFor(workspaceId: number, itemId: string, engineAgentId: string, toolkit: string): Promise<VaultItemSummary | null> {
    try {
        const item = await getVaultItem(await getWorkspaceConnection(workspaceId), itemId)
        const holds = item.sharedWithAll || item.agentIds.includes(engineAgentId)
        return holds && item.composio?.toolkit === toolkit ? item : null
    } catch {
        return null
    }
}

// The admins hear of an entry that stopped working once the answer has left, as when the box reports
// a refresh it was refused.
function alertLost({ workspaceId }: AuthenticatedWorkspace, itemId: string): void {
    after(() => alertLostVaultEntry(workspaceId, itemId))
}

// An entry that was connected and no longer answers goes back to needs_auth, for every coworker
// using it: the Vault shows it to reconnect.
async function vaultNotConnected(id: unknown, workspace: AuthenticatedWorkspace, item: VaultItemSummary, slug: string, name: string): Promise<Response> {
    const lost = item.status === 'active'
    if (lost) {
        const signedOut = await patchVaultItem(await getWorkspaceConnection(workspace.workspaceId), item.id, { status: 'needs_auth' }).then(
            () => true,
            () => false,
        )
        if (signedOut) alertLost(workspace, item.id)
    }
    return toolError(id, notConnectedMessage(name, slug, lost ? 'lost' : 'never'))
}

// The hub holds the whole file while it uploads it: Gmail itself stops at 20 MB.
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

type BoxFileRequest = { workspaceId: number; engineAgentId: string; project: ComposioProject; toolkit: string; tool: string }

async function uploadBoxFile(ctx: BoxFileRequest, requested: string): Promise<ComposioFile> {
    const { location, res } = await findBoxFile(await getWorkspaceConnection(ctx.workspaceId), ctx.engineAgentId, requested)

    const name = location.path.split('/').pop() || 'file'
    const tooLarge = new BoxFileRefusal(`${name} is over ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB, too large to attach.`)
    if (Number(res.headers.get('Content-Length') ?? 0) > MAX_ATTACHMENT_BYTES) {
        discardBody(res)
        throw tooLarge
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw tooLarge

    const contentType = res.headers.get('Content-Type')?.split(';')[0].trim() ?? ''
    const mimetype = contentType.includes('/') ? contentType : 'application/octet-stream'
    const s3key = await uploadComposioFile(ctx.project, ctx.tool, ctx.toolkit, { name, mimetype, bytes })
    return { name, mimetype, s3key }
}

async function originalToolSchema(project: ComposioProject, toolkit: string, tool: string): Promise<unknown> {
    try {
        return (await listToolkitTools(project, toolkit)).find(t => t.slug === tool)?.inputParameters
    } catch {
        return undefined
    }
}

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
    const { slug } = await params

    const engineKey = req.headers.get('x-rerun-key') ?? ''
    const engine = await authenticateEngineToken(engineKey)
    if (!engine) {
        console.warn('[composio] rejected request with invalid/absent engine key')
        return new Response('Unauthorized', { status: 401 })
    }

    // A malformed id must not fall back to the base account: that would act as the wrong mailbox.
    const instanceHeader = req.headers.get('x-rerun-instance')
    if (instanceHeader && !SERVICE_INSTANCE_ID_RE.test(instanceHeader)) return new Response('Invalid x-rerun-instance', { status: 400 })
    const instanceId = instanceHeader || undefined

    const manifest = await loadManifest(slug)
    const method = manifest?.authMethods.find(m => m.kind === 'composio' && m.composio)
    if (!manifest || !method?.composio) return new Response('Unknown Composio service', { status: 404 })
    const { toolkit, allowedTools } = method.composio

    let rpc: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }
    try {
        rpc = await req.json()
    } catch {
        return rpcError(null, -32700, 'Parse error')
    }

    const { method: rpcMethod, id, params: rpcParams } = rpc

    if (typeof rpcMethod === 'string' && rpcMethod.startsWith('notifications/')) {
        return new Response(null, { status: 202 })
    }

    if (rpcMethod === 'initialize') {
        const requested = rpcParams?.protocolVersion
        const protocolVersion = typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION
        return rpcResult(id, {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: `rerun-composio-${slug}`, version: '1.0.0' },
        })
    }

    if (rpcMethod === 'tools/list') {
        try {
            const tools = await listToolkitTools(await composioProjectOf(engine.workspaceId), toolkit)
            const allowed = allowedTools?.length ? tools.filter(t => allowedTools.includes(t.slug)) : tools
            if (allowedTools?.length && allowed.length === 0) console.warn(`[composio:${slug}] allowedTools filtered out every ${toolkit} tool`)
            return rpcResult(id, { tools: allowed.map(t => ({ name: t.slug, description: t.description, inputSchema: withFilePaths(t.inputParameters) })) })
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Composio is unavailable'
            console.error(`[composio:${slug}] tools/list failed:`, message)
            return rpcError(id, -32000, `${manifest.name} tools are temporarily unavailable.`)
        }
    }

    if (rpcMethod === 'tools/call') {
        const name = typeof rpcParams?.name === 'string' ? rpcParams.name : ''
        if (allowedTools?.length && !allowedTools.includes(name)) return rpcError(id, -32601, `Unknown tool: ${name}`)
        const args = (rpcParams?.arguments ?? {}) as Record<string, unknown>

        const engineAgentId = req.headers.get('x-rerun-agent') ?? ''
        const supabase = createServiceRoleClient()
        // The Chief of Staff's row is not read here: it only ever acts as the account of a Vault entry it holds.
        const foreman = engineAgentId === FOREMAN_AGENT_ID
        const { data: agent } = engineAgentId && !foreman ? await selectMaybeSingle(supabase, 'agents', ['id'] as const, { engine_agent_id: engineAgentId, workspace_id: engine.workspaceId }) : { data: null }
        if (!agent && !foreman) return rpcError(id, -32603, 'Coworker does not belong to the authenticated workspace')

        // A server of a Vault entry acts as the entry's account, once the calling coworker is proven to
        // hold it. The header is the engine's own: a server a coworker wrote itself never carries one.
        const vaultItemId = req.headers.get('x-rerun-vault-item')
        let vaultItem: VaultItemSummary | null = null
        if (vaultItemId) {
            vaultItem = await vaultEntryFor(engine.workspaceId, vaultItemId, engineAgentId, toolkit)
            if (!vaultItem) return rpcError(id, -32603, 'This coworker does not hold that Vault entry')
        }
        let userId: string
        if (vaultItem) userId = await composioVaultUserId(engine.workspaceId, vaultItem)
        else if (agent) userId = composioUserId(agent.id, instanceId)
        else return rpcError(id, -32603, 'This coworker does not hold that Vault entry')

        const project = await connectionProject(engine.workspaceId, userId, toolkit)
        const authConfigId = authConfigIdFor(method.composio, project)
        const missingPermission = { workspaceId: engine.workspaceId, engineAgentId, key: serviceRegistryKey(slug, instanceId), userId, toolkit, project, authConfigId, vaultItem }
        // Another process may still hold the project an account was in before it was signed in again:
        // asked afresh, an account now in the other project is no lost connection.
        const notConnected = async (message: string): Promise<Response> => {
            forgetConnectionProject(userId, toolkit)
            const now = await connectionProject(engine.workspaceId, userId, toolkit).catch(() => project)
            if (now !== project) return toolError(id, `${manifest.name} was just reconnected. Call the tool again.`)
            if (vaultItem) return vaultNotConnected(id, engine, vaultItem, slug, manifest.name)
            return notConnectedResponse(id, { workspaceId: engine.workspaceId, engineAgentId, slug, instanceId, name: manifest.name, tool: name, rawMessage: message })
        }
        const failure = async (message: string): Promise<Response> => {
            if (isMissingPermissionError(message) && (await settleMissingPermission(missingPermission))) return toolError(id, missingPermissionMessage(manifest.name, slug))
            if (isNotConnectedError(message)) return notConnected(message)
            return toolError(id, message)
        }
        // Only Composio's own error is classified: the provider's text can say "expired" about anything.
        const failed = (out: ComposioExecuteResult): Promise<Response> | Response =>
            out.error ? failure(out.error) : toolError(id, toolFailureMessage(manifest.name, out.data))

        try {
            // Checked before any attachment is uploaded, since a refused sender sends nothing.
            const sender = requestedGmailSender(name, args)
            if (sender) {
                const listing = await executeTool(project, GMAIL_LIST_SEND_AS, userId, { user_id: args.user_id ?? 'me' })
                if (!listing.successful) return failed(listing)
                const refusal = unverifiedSenderMessage(listing.data, sender)
                if (refusal) return toolError(id, refusal)
            }

            let toolArgs: Record<string, unknown>
            try {
                const fileRequest = { workspaceId: engine.workspaceId, engineAgentId, project, toolkit, tool: name }
                toolArgs = await resolveFileArgs(await originalToolSchema(project, toolkit, name), args, path => uploadBoxFile(fileRequest, path))
            } catch (err) {
                if (err instanceof BoxFileRefusal) return toolError(id, err.message)
                console.error(`[composio:${slug}] tools/call ${name}: file upload failed:`, err instanceof Error ? err.message : err)
                return toolError(id, `${manifest.name} is temporarily unavailable. Try again later.`)
            }

            const out = await executeTool(project, name, userId, toolArgs)
            if (!out.successful) return failed(out)
            return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(out.data) }], structuredContent: out.data })
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Tool failed'
            // Order matters: Composio reports a missing connected account as a 404 too, so the
            // not-connected check must run before the 404 → unknown-tool mapping.
            if (isNotConnectedError(message)) return notConnected(message)
            if (isMissingPermissionError(message) && (await settleMissingPermission(missingPermission))) return toolError(id, missingPermissionMessage(manifest.name, slug))
            if (err instanceof ComposioApiError && err.status === 404) return rpcError(id, -32601, `Unknown tool: ${name}`)
            console.error(`[composio:${slug}] tools/call ${name} failed:`, message)
            return toolError(id, `${manifest.name} is temporarily unavailable. Try again later.`)
        }
    }

    return rpcError(id, -32601, `Method not found: ${rpcMethod}`)
}
