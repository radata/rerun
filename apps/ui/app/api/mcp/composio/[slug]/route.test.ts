import { beforeEach, describe, expect, it, vi } from 'vitest'

import { loadManifest } from '@/app/api/_services/services.service'
import { authenticateEngineToken, getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import { ComposioApiError, composioUserId, composioVaultOwnUserId, deleteConnectedAccount, executeTool, getAuthConfigScopes, getConnectedAccount, listToolkitTools, uploadComposioFile } from '@/lib/composio/client'
import { fetchRawFile } from '@/lib/engine/client'
import { readRegistry, type RegistryEntry, upsertRegistryEntry } from '@/lib/services/registry'
import type { EngineConnection } from '@/lib/engine/types'
import { serviceManifestSchema } from '@/lib/services/manifest'
import { fakeSupabase, type FakeSupabase, type SupabaseCall } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'
import { POST } from './route'
import { getVaultItem, patchVaultItem } from '@/lib/engine/vault-client'
import { alertLostVaultEntry } from '@/app/api/_services/vault-alert.service'

vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/app/api/_services/services.service', () => ({ loadManifest: vi.fn() }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ authenticateEngineToken: vi.fn(), getWorkspaceConnection: vi.fn() }))
vi.mock('@/lib/services/registry', () => ({ readRegistry: vi.fn(), upsertRegistryEntry: vi.fn() }))
vi.mock('@/lib/engine/vault-client', () => ({ getVaultItem: vi.fn(), patchVaultItem: vi.fn(async () => ({})) }))
vi.mock('@/app/api/_services/vault-alert.service', () => ({ alertLostVaultEntry: vi.fn(async () => {}) }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: vi.fn(async () => ({ organizationId: null, name: 'Rerun' })) }))
vi.mock('next/server', () => ({ after: (task: () => unknown) => void task() }))
vi.mock('@/lib/composio/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/composio/client')>()), executeTool: vi.fn(), listToolkitTools: vi.fn(), uploadComposioFile: vi.fn(), getConnectedAccount: vi.fn(), getAuthConfigScopes: vi.fn(), deleteConnectedAccount: vi.fn(async () => {}) }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/engine/client')>()), fetchRawFile: vi.fn() }))

const BOX_KEY = 'box-key-of-workspace-7'
const WORKSPACE_ID = 7

const MIGRATED_COWORKER = '11111111-1111-4111-8111-111111111111'
const FOREIGN_COWORKER = '99999999-9999-4999-8999-999999999999'

const AGENTS = [
    { id: 'agent-own', workspace_id: WORKSPACE_ID, engine_agent_id: 'engine-own' },
    { id: 'agent-foreign', workspace_id: 99, engine_agent_id: 'engine-foreign' },
    { id: MIGRATED_COWORKER, workspace_id: WORKSPACE_ID, engine_agent_id: 'engine-migrated' },
    { id: FOREIGN_COWORKER, workspace_id: 99, engine_agent_id: 'engine-foreign-migrated' },
]

const manifest = serviceManifestSchema.parse({
    slug: 'gmail',
    name: 'Gmail',
    authMethods: [{ id: 'composio', kind: 'composio', composio: { toolkit: 'gmail', authConfigId: 'ac_1', allowedTools: ['GMAIL_SEND_EMAIL', 'GMAIL_LIST_THREADS'] } }],
})

function eqValue(calls: readonly SupabaseCall[], column: string): unknown {
    return calls.find(call => call.method === 'eq' && call.args[0] === column)?.args[1]
}

function resolve(table: string, calls: readonly SupabaseCall[]) {
    if (table !== 'agents') return undefined
    const id = eqValue(calls, 'id')
    const match = AGENTS.find(agent => agent.workspace_id === eqValue(calls, 'workspace_id') && (id === undefined ? agent.engine_agent_id === eqValue(calls, 'engine_agent_id') : agent.id === id))
    return { data: match ? { id: match.id } : null }
}

function request(body: unknown, headers: Record<string, string> = {}) {
    return new Request('https://rerun.test/api/mcp/composio/gmail', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-rerun-key': BOX_KEY, 'x-rerun-agent': 'engine-own', ...headers },
        body: JSON.stringify(body),
    })
}

function context(slug = 'gmail') {
    return { params: Promise.resolve({ slug }) }
}

function toolCall(name: string) {
    return { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { to: 'a@b.c' } } }
}

describe('POST /api/mcp/composio/[slug]', () => {
    let db: FakeSupabase

    beforeEach(() => {
        vi.clearAllMocks()
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        db = fakeSupabase(resolve)
        withServiceRole(db)
        vi.mocked(authenticateEngineToken).mockImplementation(async token => (token === BOX_KEY ? { workspaceId: WORKSPACE_ID } : null))
        vi.mocked(loadManifest).mockResolvedValue(manifest)
        vi.mocked(executeTool).mockResolvedValue({ successful: true, data: { id: 'msg-1' }, error: null })
    })

    it('answers 401 without an engine key and loads no manifest', async () => {
        const response = await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-key': '' }), context())

        expect(response.status).toBe(401)
        expect(loadManifest).not.toHaveBeenCalled()
        expect(executeTool).not.toHaveBeenCalled()
    })

    it('answers 401 with an engine key that names no machine', async () => {
        const response = await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-key': 'forged-key' }), context())

        expect(response.status).toBe(401)
        expect(authenticateEngineToken).toHaveBeenCalledWith('forged-key')
        expect(executeTool).not.toHaveBeenCalled()
    })

    it('answers 404 for a slug the catalog does not know', async () => {
        vi.mocked(loadManifest).mockResolvedValue(null)

        const response = await POST(request(toolCall('GMAIL_SEND_EMAIL')), context('nope'))

        expect(response.status).toBe(404)
        expect(loadManifest).toHaveBeenCalledWith('nope')
    })

    it('answers 404 for a service that is not connected through Composio', async () => {
        vi.mocked(loadManifest).mockResolvedValue(serviceManifestSchema.parse({ slug: 'linear', name: 'Linear', authMethods: [{ id: 'key', kind: 'key' }] }))

        const response = await POST(request(toolCall('LINEAR_CREATE_ISSUE')), context('linear'))

        expect(response.status).toBe(404)
    })

    it('refuses a tool outside allowedTools with -32601 before touching the agent or Composio', async () => {
        const response = await POST(request(toolCall('GMAIL_DELETE_EVERYTHING')), context())

        expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Unknown tool: GMAIL_DELETE_EVERYTHING' } })
        expect(db.chainsOn('agents')).toHaveLength(0)
        expect(executeTool).not.toHaveBeenCalled()
    })

    it('lists only the allowed tools of the toolkit', async () => {
        vi.mocked(listToolkitTools).mockResolvedValue([
            { slug: 'GMAIL_SEND_EMAIL', name: 'Send', description: 'Send an email', inputParameters: {} },
            { slug: 'GMAIL_DELETE_EVERYTHING', name: 'Delete', description: 'Delete all mail', inputParameters: {} },
        ])

        const response = await POST(request({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), context())

        const body = await response.json()
        expect(body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['GMAIL_SEND_EMAIL'])
    })

    it('refuses an engine agent of another workspace', async () => {
        const response = await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-agent': 'engine-foreign' }), context())

        expect(await response.json()).toMatchObject({ error: { code: -32603, message: 'Coworker does not belong to the authenticated workspace' } })
        expect(eqValue(db.chainsOn('agents')[0], 'workspace_id')).toBe(WORKSPACE_ID)
        expect(executeTool).not.toHaveBeenCalled()
    })

    it('refuses a tool call that names no engine agent', async () => {
        const response = await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-agent': '' }), context())

        expect(await response.json()).toMatchObject({ error: { code: -32603 } })
        expect(db.chainsOn('agents')).toHaveLength(0)
        expect(executeTool).not.toHaveBeenCalled()
    })

    it('runs the tool as the Composio user derived from the agent resolved in the workspace', async () => {
        const response = await POST(request(toolCall('GMAIL_SEND_EMAIL')), context())

        expect(await response.json()).toMatchObject({ result: { structuredContent: { id: 'msg-1' } } })
        expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId('agent-own'), { to: 'a@b.c' })
    })

    it('runs the tool as the Composio user of the instance named by x-rerun-instance', async () => {
        await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-instance': 'k3x9ab' }), context())

        expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId('agent-own', 'k3x9ab'), { to: 'a@b.c' })
        expect(composioUserId('agent-own', 'k3x9ab')).toBe(`${composioUserId('agent-own')}_k3x9ab`)
    })

    it('answers 400 to a malformed instance id rather than acting as the base account', async () => {
        const response = await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-instance': '../other' }), context())

        expect(response.status).toBe(400)
        expect(executeTool).not.toHaveBeenCalled()
    })

    describe('an email sent from a chosen address', () => {
        const SEND_AS = { sendAs: [{ sendAsEmail: 'hello@sprout.test', isPrimary: true }, { sendAsEmail: 'orders@sprout.test', verificationStatus: 'accepted' }] }

        function sendFrom(from: string) {
            return { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'GMAIL_SEND_EMAIL', arguments: { recipient_email: 'a@b.c', from_email: from } } }
        }

        beforeEach(() => {
            vi.mocked(executeTool).mockImplementation(async (_project, tool) => (tool === 'GMAIL_LIST_SEND_AS' ? { successful: true, data: SEND_AS, error: null } : { successful: true, data: { id: 'msg-1' }, error: null }))
        })

        it('sends from a verified alias of the account', async () => {
            const response = await POST(request(sendFrom('orders@sprout.test')), context())

            expect(await response.json()).toMatchObject({ result: { structuredContent: { id: 'msg-1' } } })
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_LIST_SEND_AS', composioUserId('agent-own'), { user_id: 'me' })
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId('agent-own'), { recipient_email: 'a@b.c', from_email: 'orders@sprout.test' })
        })

        it('refuses an address the account cannot send as, and sends nothing', async () => {
            const response = await POST(request(sendFrom('press@sprout.test')), context())

            const body = await response.json()
            expect(body.result.isError).toBe(true)
            expect(JSON.parse(body.result.content[0].text).error).toContain('Send from one of: hello@sprout.test, orders@sprout.test.')
            expect(executeTool).not.toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', expect.anything(), expect.anything())
        })

        it('answers a listing that fails as the send itself would have failed', async () => {
            vi.mocked(executeTool).mockResolvedValue({ successful: false, data: null, error: 'Rate limit reached' })

            const response = await POST(request(sendFrom('orders@sprout.test')), context())

            expect(JSON.parse((await response.json()).result.content[0].text)).toEqual({ error: 'Rate limit reached' })
            expect(executeTool).toHaveBeenCalledTimes(1)
        })

        it('lists nothing for an email sent from the default address', async () => {
            await POST(request(toolCall('GMAIL_SEND_EMAIL')), context())

            expect(executeTool).toHaveBeenCalledTimes(1)
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId('agent-own'), { to: 'a@b.c' })
        })
    })

    it.each([
        [{ http_error: '429 Client Error: Too Many Requests for url: https://oauth.reddit.com/search.json?q=Aftershock', message: '', status_code: 429 }, 'Gmail is rate limiting requests (HTTP 429). Wait a few minutes, then retry with fewer calls at once.'],
        [{ status_code: 500, http_error: '500 Server Error for url: https://api.example.com/v1/items?key=secret' }, 'Gmail answered HTTP 500: 500 Server Error for url: https://api.example.com'],
        [{ status_code: 404, http_error: '404 Client Error: Not Found for url: https://api.telegram.org/bot123:SECRET/sendMessage' }, 'Gmail answered HTTP 404: 404 Client Error: Not Found for url: https://api.telegram.org'],
    ])('names the HTTP status Composio leaves out of an empty error (RER-959): %j', async (data, error) => {
        vi.mocked(executeTool).mockResolvedValue({ successful: false, error: '', data })
        const body = await (await POST(request(toolCall('GMAIL_LIST_THREADS')), context())).json()
        expect(body.result.isError).toBe(true)
        expect(JSON.parse(body.result.content[0].text)).toEqual({ error })
    })

    describe('a Composio account that is not connected', () => {
        const NO_ACCOUNT = 'No connected account found for user local_agent_agent-own and toolkit gmail'
        const conn: EngineConnection = { baseUrl: 'https://box.test', apiKey: 'k' }

        function registryWith(entry: Partial<RegistryEntry>) {
            const gmail: RegistryEntry = { config: {}, mcpServers: ['gmail'], envKeys: [], skills: [], installedAt: '2026-10-16T08:30:21Z', status: 'needs_auth', composio: { toolkit: 'gmail', serverName: 'gmail' }, ...entry }
            vi.mocked(readRegistry).mockResolvedValue({ services: { gmail } })
            return gmail
        }

        async function errorText(response: Response): Promise<string> {
            const body = await response.json()
            expect(body.result.isError).toBe(true)
            return JSON.parse(body.result.content[0].text).error
        }

        beforeEach(() => {
            vi.mocked(getWorkspaceConnection).mockResolvedValue(conn)
            vi.mocked(executeTool).mockResolvedValue({ successful: false, data: null, error: NO_ACCOUNT })
        })

        it('tells the agent the app was never connected and to suggest it, leaving the registry alone', async () => {
            registryWith({ status: 'needs_auth' })

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))

            expect(text).toBe('Gmail is not connected yet. Call suggest_service with slug "gmail" so the user gets a Connect card, then end your turn.')
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
            expect(console.warn).toHaveBeenCalledWith('[composio:gmail] tools/call GMAIL_LIST_THREADS: not connected (never):', NO_ACCOUNT)
        })

        it('leaves an active entry alone when only the provider says "expired", Composio giving no error', async () => {
            registryWith({ status: 'active', composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_1' } })
            vi.mocked(executeTool).mockResolvedValue({ successful: false, error: '', data: { status_code: 410, message: 'The invite link has expired' } })

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))

            expect(text).toBe('Gmail answered HTTP 410: The invite link has expired')
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
        })

        // A process that found the account in the unbranded project, before it was signed in again in
        // Rerun's: the account is not lost, the call only has to be made again.
        it('asks the project afresh before calling an account lost', async () => {
            vi.stubEnv('COMPOSIO_API_KEY', 'rerun-key')
            vi.stubEnv('COMPOSIO_WHITE_LABEL_API_KEY', 'neutral-key')
            let holder = 'neutral-key'
            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: string, init?: RequestInit) => Response.json({ items: (init?.headers as Record<string, string>)['x-api-key'] === holder ? [{ id: 'ca' }] : [] })),
            )
            vi.mocked(executeTool).mockImplementation(async () => {
                holder = 'rerun-key'
                return { successful: false, data: null, error: NO_ACCOUNT }
            })
            registryWith({ status: 'active', composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_1' } })
            try {
                const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))

                expect(text).toBe('Gmail was just reconnected. Call the tool again.')
                expect(vi.mocked(executeTool).mock.calls[0][0]).toBe('white_label')
                expect(upsertRegistryEntry).not.toHaveBeenCalled()
            } finally {
                vi.unstubAllEnvs()
                vi.unstubAllGlobals()
            }
        })

        it('tells the agent a connected account was lost and sends the entry back to needs_auth', async () => {
            const entry = registryWith({ status: 'active', composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_1', accountLabel: 'me@x.com' } })

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))

            expect(text).toBe('Gmail\'s connection expired or was revoked. Call suggest_service with slug "gmail" so the user gets a Connect card, then end your turn.')
            expect(upsertRegistryEntry).toHaveBeenCalledWith(conn, 'engine-own', 'gmail', { ...entry, status: 'needs_auth', composio: { toolkit: 'gmail', serverName: 'gmail' } })
        })

        it('sends the instance entry back to needs_auth, and still points suggest_service at the app', async () => {
            const extra: RegistryEntry = { config: {}, mcpServers: ['gmail-k3x9ab'], envKeys: [], skills: [], installedAt: '2026-10-16T08:30:21Z', status: 'active', instanceId: 'k3x9ab', label: 'ops@x.com', composio: { toolkit: 'gmail', serverName: 'gmail-k3x9ab', connectedAccountId: 'ca_2' } }
            const base = registryWith({ status: 'active', composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_1' } })
            vi.mocked(readRegistry).mockResolvedValue({ services: { gmail: base, 'gmail@k3x9ab': extra } })

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS'), { 'x-rerun-instance': 'k3x9ab' }), context()))

            expect(text).toMatch(/^Gmail's connection expired or was revoked\. Call suggest_service with slug "gmail"/)
            expect(upsertRegistryEntry).toHaveBeenCalledTimes(1)
            expect(upsertRegistryEntry).toHaveBeenCalledWith(conn, 'engine-own', 'gmail@k3x9ab', { ...extra, status: 'needs_auth', composio: { toolkit: 'gmail', serverName: 'gmail-k3x9ab' } })
        })

        it('sorts a thrown not-connected 404 the same way, before mapping 404 to an unknown tool', async () => {
            registryWith({ status: 'needs_auth' })
            vi.mocked(executeTool).mockRejectedValue(new ComposioApiError(404, `Composio POST /tools/execute/GMAIL_LIST_THREADS failed (404): ${NO_ACCOUNT}`))

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))

            expect(text).toMatch(/^Gmail is not connected yet\. Call suggest_service with slug "gmail"/)
        })

        it('falls back to a first connection when the registry cannot be read', async () => {
            vi.mocked(readRegistry).mockRejectedValue(new Error('box unreachable'))

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))

            expect(text).toMatch(/^Gmail is not connected yet\./)
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
        })
    })

    describe('a connection missing a permission', () => {
        // What Composio answered for the Google Slides connection of RER-528, granted the email only.
        const SCOPE_INSUFFICIENT = JSON.stringify({
            error: {
                code: 403,
                message: 'Request had insufficient authentication scopes.',
                status: 'PERMISSION_DENIED',
                details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', domain: 'googleapis.com', metadata: { method: 'google.apps.slides.v1.PresentationsService.GetPresentation', service: 'slides.googleapis.com' } }],
            },
        })
        const REQUESTED = ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/userinfo.email']
        const conn: EngineConnection = { baseUrl: 'https://box.test', apiKey: 'k' }
        const entry: RegistryEntry = { config: {}, mcpServers: ['gmail'], envKeys: [], skills: [], installedAt: '2026-11-30T06:33:09Z', status: 'active', composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_partial', accountLabel: 'me@x.com' } }
        const vaultEntry = { id: 'item-1', kind: 'service', slug: 'gmail', name: 'Gmail', status: 'active', agentIds: ['engine-own'], sharedWithAll: false, composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_vault_partial' }, config: {}, mcpServers: [], skills: [], envKeys: [], tokens: [], createdBy: null, createdAt: '', updatedAt: '' }

        function account(id: string, userId: string, grantedScopes: string[]) {
            vi.mocked(getConnectedAccount).mockResolvedValue({ id, userId, authConfigId: 'ac_1', status: 'ACTIVE', toolkit: 'gmail', grantedScopes })
        }

        async function errorText(response: Response): Promise<string> {
            const body = await response.json()
            expect(body.result.isError).toBe(true)
            return JSON.parse(body.result.content[0].text).error
        }

        beforeEach(() => {
            vi.mocked(getWorkspaceConnection).mockResolvedValue(conn)
            vi.mocked(readRegistry).mockResolvedValue({ services: { gmail: entry } })
            vi.mocked(getAuthConfigScopes).mockResolvedValue(REQUESTED)
            vi.mocked(executeTool).mockResolvedValue({ successful: false, data: null, error: SCOPE_INSUFFICIENT })
        })

        it("sends the coworker's app back to Connect, deletes the partial account and tells the agent to have every box ticked", async () => {
            account('ca_partial', composioUserId('agent-own'), ['https://www.googleapis.com/auth/userinfo.email', 'openid'])

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))

            expect(text).toBe('Gmail is connected without every permission it needs. Call suggest_service with slug "gmail" so the user gets a Connect card, tell them to tick every box on Google\'s screen, then end your turn.')
            expect(getConnectedAccount).toHaveBeenCalledWith('rerun', 'ca_partial')
            expect(deleteConnectedAccount).toHaveBeenCalledWith('rerun', 'ca_partial')
            expect(upsertRegistryEntry).toHaveBeenCalledWith(conn, 'engine-own', 'gmail', { ...entry, status: 'needs_auth', composio: { toolkit: 'gmail', serverName: 'gmail' } })
        })

        it('still sends the app back to Connect when Composio cannot delete the partial account', async () => {
            account('ca_partial', composioUserId('agent-own'), ['openid'])
            vi.mocked(deleteConnectedAccount).mockRejectedValueOnce(new Error('Composio down'))

            expect(await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))).toMatch(/^Gmail is connected without every permission it needs\./)
            expect(upsertRegistryEntry).toHaveBeenCalledWith(conn, 'engine-own', 'gmail', expect.objectContaining({ status: 'needs_auth' }))
        })

        it('sends a Vault entry back to its sign-in, without deleting its account before the reconnect', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(vaultEntry as never)
            account('ca_vault_partial', composioVaultOwnUserId(WORKSPACE_ID, 'item-1'), ['openid'])

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS'), { 'x-rerun-vault-item': 'item-1' }), context()))

            expect(text).toMatch(/^Gmail is connected without every permission it needs\./)
            expect(patchVaultItem).toHaveBeenCalledWith(conn, 'item-1', { status: 'needs_auth' })
            expect(alertLostVaultEntry).toHaveBeenCalledWith(WORKSPACE_ID, 'item-1')
            expect(deleteConnectedAccount).not.toHaveBeenCalled()
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
        })

        it('keeps telling every caller of a Vault entry already sent back to its sign-in, without flagging it again', async () => {
            vi.mocked(getVaultItem).mockResolvedValue({ ...vaultEntry, status: 'needs_auth' } as never)
            account('ca_vault_partial', composioVaultOwnUserId(WORKSPACE_ID, 'item-1'), ['openid'])

            const text = await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS'), { 'x-rerun-vault-item': 'item-1' }), context()))

            expect(text).toMatch(/^Gmail is connected without every permission it needs\./)
            expect(patchVaultItem).not.toHaveBeenCalled()
            expect(alertLostVaultEntry).not.toHaveBeenCalled()
            expect(deleteConnectedAccount).not.toHaveBeenCalled()
        })

        it('never judges an account of another app the registry names', async () => {
            vi.mocked(getConnectedAccount).mockResolvedValue({ id: 'ca_partial', userId: composioUserId('agent-own'), authConfigId: 'ac_drive', status: 'ACTIVE', toolkit: 'googledrive', grantedScopes: ['openid'] })

            expect(await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))).toBe(SCOPE_INSUFFICIENT)
            expect(deleteConnectedAccount).not.toHaveBeenCalled()
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
        })

        it('passes the error on and changes nothing when the account holds every permission the app asks for', async () => {
            account('ca_partial', composioUserId('agent-own'), [...REQUESTED, 'openid'])

            expect(await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))).toBe(SCOPE_INSUFFICIENT)
            expect(deleteConnectedAccount).not.toHaveBeenCalled()
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
        })

        it('never judges an account the registry names for another user', async () => {
            account('ca_partial', composioUserId(FOREIGN_COWORKER), ['openid'])

            expect(await errorText(await POST(request(toolCall('GMAIL_LIST_THREADS')), context()))).toBe(SCOPE_INSUFFICIENT)
            expect(deleteConnectedAccount).not.toHaveBeenCalled()
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
        })
    })

    describe('a server of a Vault entry', () => {
        const entry = (over: Record<string, unknown> = {}) => ({ id: 'item-1', kind: 'service', slug: 'gmail', name: 'Gmail', status: 'active', agentIds: ['engine-own'], sharedWithAll: false, composio: { toolkit: 'gmail', serverName: 'gmail' }, config: {}, mcpServers: [], skills: [], envKeys: [], tokens: [], createdBy: null, createdAt: '', updatedAt: '', ...over })

        beforeEach(() => {
            vi.mocked(getWorkspaceConnection).mockResolvedValue({ baseUrl: 'https://engine.test', apiKey: null } as EngineConnection)
        })

        // The foreman has no agent row: an entry it holds is the only account it ever acts as.
        it('serves the foreman through an entry it holds, and only through one', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(entry({ agentIds: ['foreman'] }) as never)
            await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1', 'x-rerun-agent': 'foreman' }), context())
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioVaultOwnUserId(WORKSPACE_ID, 'item-1'), { to: 'a@b.c' })

            vi.mocked(executeTool).mockClear()
            const bare = await (await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-agent': 'foreman' }), context())).json()
            expect(bare.error.message).toMatch(/does not hold/)
            vi.mocked(getVaultItem).mockResolvedValue(entry() as never)
            const notHeld = await (await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1', 'x-rerun-agent': 'foreman' }), context())).json()
            expect(notHeld.error.message).toMatch(/does not hold/)
            expect(executeTool).not.toHaveBeenCalled()
        })

        it("acts as the entry's own Composio account", async () => {
            vi.mocked(getVaultItem).mockResolvedValue(entry() as never)
            await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioVaultOwnUserId(WORKSPACE_ID, 'item-1'), { to: 'a@b.c' })
            expect(composioVaultOwnUserId(WORKSPACE_ID, 'item-1')).toContain(`_vault_${WORKSPACE_ID}_`)
        })

        it('keeps the account a migrated entry was connected with, when its coworker is of the workspace', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(entry({ composio: { toolkit: 'gmail', serverName: 'gmail', userId: composioUserId(MIGRATED_COWORKER) } }) as never)
            await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId(MIGRATED_COWORKER), { to: 'a@b.c' })
        })

        it.each([
            ['a coworker of another workspace', composioUserId(FOREIGN_COWORKER)],
            ['an entry of another workspace', composioVaultOwnUserId(99, 'item-9')],
            ['a coworker in another namespace', `prod_agent_${MIGRATED_COWORKER}`],
        ])("acts as the entry's own account when the box names %s", async (_what, userId) => {
            vi.mocked(getVaultItem).mockResolvedValue(entry({ composio: { toolkit: 'gmail', serverName: 'gmail', userId } }) as never)
            await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())
            expect(executeTool).toHaveBeenCalledTimes(1)
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioVaultOwnUserId(WORKSPACE_ID, 'item-1'), { to: 'a@b.c' })
        })

        it('serves a coworker holding the entry through everyone, and refuses one that does not hold it', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(entry({ agentIds: [], sharedWithAll: true }) as never)
            await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())
            expect(executeTool).toHaveBeenCalledTimes(1)

            vi.mocked(getVaultItem).mockResolvedValue(entry({ agentIds: ['someone-else'] }) as never)
            const refused = await (await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())).json()
            expect(refused.error.message).toMatch(/does not hold/)
            expect(executeTool).toHaveBeenCalledTimes(1)
        })

        it('refuses an entry of another app, or one the box no longer has', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(entry({ composio: { toolkit: 'slack', serverName: 'slack' } }) as never)
            expect((await (await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())).json()).error).toBeDefined()
            vi.mocked(getVaultItem).mockRejectedValue(new Error('404'))
            expect((await (await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'gone' }), context())).json()).error).toBeDefined()
            expect(executeTool).not.toHaveBeenCalled()
        })

        it('sends an entry that lost its account back to its sign-in, for every coworker', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(entry() as never)
            vi.mocked(executeTool).mockResolvedValue({ successful: false, data: null, error: 'No connected account found' })
            const body = await (await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())).json()
            expect(body.result.content[0].text).toMatch(/expired or was revoked/)
            expect(patchVaultItem).toHaveBeenCalledWith(expect.anything(), 'item-1', { status: 'needs_auth' })
            expect(alertLostVaultEntry).toHaveBeenCalledWith(WORKSPACE_ID, 'item-1')
            expect(upsertRegistryEntry).not.toHaveBeenCalled()
        })

        it('tells the admins only once, and never when the box kept the entry signed in', async () => {
            vi.mocked(executeTool).mockResolvedValue({ successful: false, data: null, error: 'No connected account found' })
            vi.mocked(getVaultItem).mockResolvedValue(entry({ status: 'needs_auth' }) as never)
            await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())
            expect(alertLostVaultEntry).not.toHaveBeenCalled()

            vi.mocked(getVaultItem).mockResolvedValue(entry() as never)
            vi.mocked(patchVaultItem).mockRejectedValueOnce(new Error('box unreachable'))
            await POST(request(toolCall('GMAIL_SEND_EMAIL'), { 'x-rerun-vault-item': 'item-1' }), context())
            expect(alertLostVaultEntry).not.toHaveBeenCalled()
        })
    })

    describe('a file of the box', () => {
        const conn: EngineConnection = { baseUrl: 'https://box.test', apiKey: 'k' }
        const FILE_UPLOADABLE = { type: 'object', required: ['name', 'mimetype', 's3key'], properties: { name: { type: 'string' }, s3key: { type: 'string' }, mimetype: { type: 'string' } }, file_uploadable: true }
        const SEND_SCHEMA = { type: 'object', properties: { recipient_email: { type: 'string' }, attachment: { anyOf: [FILE_UPLOADABLE, { type: 'array', items: FILE_UPLOADABLE }] } } }

        function send(attachment: unknown) {
            return request({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'GMAIL_SEND_EMAIL', arguments: { recipient_email: 'press@hotel.test', attachment } } })
        }

        async function errorText(response: Response): Promise<string> {
            const body = await response.json()
            expect(body.result.isError).toBe(true)
            return JSON.parse(body.result.content[0].text).error
        }

        function boxFile(bytes: number, type = 'application/pdf') {
            return new Response(new Uint8Array(bytes), { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(bytes) } })
        }

        beforeEach(() => {
            vi.mocked(getWorkspaceConnection).mockResolvedValue(conn)
            vi.mocked(listToolkitTools).mockResolvedValue([{ slug: 'GMAIL_SEND_EMAIL', name: 'Send', description: 'Send an email', inputParameters: SEND_SCHEMA }])
            vi.mocked(fetchRawFile).mockResolvedValue(boxFile(1024))
            vi.mocked(uploadComposioFile).mockResolvedValue('project/files/kit.pdf')
        })

        it('lists a file input as the path of a file, never as a Composio key', async () => {
            const body = await (await POST(request({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), context())).json()

            const attachment = body.result.tools[0].inputSchema.properties.attachment
            expect(attachment.anyOf[0]).toMatchObject({ type: 'string' })
            expect(JSON.stringify(attachment)).not.toContain('s3key')
        })

        it('uploads the file of the coworker privately and sends its key to Composio', async () => {
            const response = await POST(send('verified-kit/kit.pdf'), context())

            expect(await response.json()).toMatchObject({ result: { structuredContent: { id: 'msg-1' } } })
            expect(fetchRawFile).toHaveBeenCalledWith(conn, '/agents/engine-own/files', 'verified-kit/kit.pdf')
            expect(uploadComposioFile).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', 'gmail', { name: 'kit.pdf', mimetype: 'application/pdf', bytes: expect.any(Uint8Array) })
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId('agent-own'), {
                recipient_email: 'press@hotel.test',
                attachment: { name: 'kit.pdf', mimetype: 'application/pdf', s3key: 'project/files/kit.pdf' },
            })
        })

        it('reads an absolute path of the shared space in the shared files', async () => {
            await POST(send(['/home/rerun/rerun/shared/content/media-kit.pdf']), context())

            expect(fetchRawFile).toHaveBeenCalledWith(conn, '/shared/files', 'content/media-kit.pdf')
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId('agent-own'), expect.objectContaining({ attachment: [{ name: 'media-kit.pdf', mimetype: 'application/pdf', s3key: 'project/files/kit.pdf' }] }))
        })

        it('finds a relative path in the shared space when the coworker workspace has no such file', async () => {
            vi.mocked(fetchRawFile).mockImplementation(async (_conn, base) => (base === '/shared/files' ? boxFile(1024) : Response.json({ error: 'file not found' }, { status: 404 })))

            await POST(send('content/media-kit.pdf'), context())

            expect(vi.mocked(fetchRawFile).mock.calls.map(([, base, path]) => [base, path])).toEqual([
                ['/agents/engine-own/files', 'content/media-kit.pdf'],
                ['/shared/files', 'content/media-kit.pdf'],
            ])
            expect(executeTool).toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', composioUserId('agent-own'), expect.objectContaining({ attachment: { name: 'media-kit.pdf', mimetype: 'application/pdf', s3key: 'project/files/kit.pdf' } }))
        })

        it('says which file is missing once both places are looked at, and sends nothing', async () => {
            vi.mocked(fetchRawFile).mockImplementation(async () => Response.json({ error: 'file not found' }, { status: 404 }))

            const text = await errorText(await POST(send('verified-kit/gone.pdf'), context()))

            expect(text).toBe('No file at verified-kit/gone.pdf in your files or the shared space.')
            expect(vi.mocked(fetchRawFile).mock.calls.map(([, base]) => base)).toEqual(['/agents/engine-own/files', '/shared/files'])
            expect(uploadComposioFile).not.toHaveBeenCalled()
            expect(executeTool).not.toHaveBeenCalled()
        })

        it('refuses a file over the limit before reading it, and sends nothing', async () => {
            vi.mocked(fetchRawFile).mockResolvedValue(new Response(null, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(26 * 1024 * 1024) } }))

            const text = await errorText(await POST(send('films/trip.mp4'), context()))

            expect(text).toBe('trip.mp4 is over 25 MB, too large to attach.')
            expect(uploadComposioFile).not.toHaveBeenCalled()
            expect(executeTool).not.toHaveBeenCalled()
        })

        it('refuses a sender the account cannot send as before reading any attachment', async () => {
            vi.mocked(executeTool).mockResolvedValue({ successful: true, data: { sendAs: [{ sendAsEmail: 'hello@hotel.test', isPrimary: true }] }, error: null })

            const text = await errorText(await POST(request({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'GMAIL_SEND_EMAIL', arguments: { recipient_email: 'press@hotel.test', from_email: 'press@elsewhere.test', attachment: 'verified-kit/kit.pdf' } } }), context()))

            expect(text).toContain('"press@elsewhere.test" is not a verified')
            expect(fetchRawFile).not.toHaveBeenCalled()
            expect(uploadComposioFile).not.toHaveBeenCalled()
            expect(executeTool).not.toHaveBeenCalledWith('rerun', 'GMAIL_SEND_EMAIL', expect.anything(), expect.anything())
        })

        it('refuses the workspace of another coworker without reading it', async () => {
            const text = await errorText(await POST(send('/home/rerun/rerun/agents/engine-foreign/workspace/kit.pdf'), context()))

            expect(text).toMatch(/^Give the path of a file in your workspace or in the shared space/)
            expect(fetchRawFile).not.toHaveBeenCalled()
            expect(executeTool).not.toHaveBeenCalled()
        })
    })
})
