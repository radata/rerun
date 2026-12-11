// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { catalog, entry, paidApps, resetCatalog, useRegistry } from './services.harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { compileService, decompileService } from '@/lib/services/compiler'
import { getMcpServerStatuses, supportsVault } from '@/lib/engine/client'
import { deleteVaultItem, patchVaultItem, updateVaultItemEnv } from '@/lib/engine/vault-client'
import { compileIntoVault } from '@/lib/vault/install'
import { AppError } from '@/lib/i18n/action-error'
import { type RegistryEntry, removeRegistryEntry, upsertRegistryEntry } from '@/lib/services/registry'
import { resolveAgentTarget } from '@/app/api/_services/chat.service'
import { syncAppConnector } from '@rerun/cloud/apps.server'
import { fakeSupabase } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'
import { searchDocs } from '@/lib/foreman/search-docs'
import { fetchPublic } from '@/lib/net/public-fetch'
import { RERUN_BRAND } from '@rerun/contracts'
import { dispatchHubTool } from './hub-dispatch.service'
import { getServiceDetails, installService, installedFromRegistry, listCatalogServices, listInstalledServices, markComposioAuthorized, markServiceAuthorized, resetServiceConnection, searchServices, uninstallService } from './services.service'

const brands = vi.hoisted(() => new Map<number, string | null>())
vi.mock('@/lib/brand/workspace', async importOriginal => {
    const original = await importOriginal<typeof import('@/lib/brand/workspace')>()
    const { RERUN_BRAND: rerun } = await import('@rerun/contracts')
    return { ...original, workspaceBrand: async (workspaceId: number) => (brands.has(workspaceId) ? { ...rerun, organizationId: brands.get(workspaceId) ?? null } : original.workspaceBrand(workspaceId)) }
})

beforeEach(resetCatalog)

describe('installService', () => {
    it('allocates a new account when the app takes several', async () => {
        useRegistry({ services: { gmail: entry() } })
        const result = await installService('agent', 'gmail', {}, undefined, undefined, { newInstance: true })

        expect(result.key).toMatch(/^gmail@[a-z0-9]{6}$/)
        const [, , , , , instance] = vi.mocked(compileService).mock.calls[0]
        expect(instance).toMatchObject({ key: result.key, label: 'Gmail 2' })
    })

    it('allocates a new account of an app with a key, like any app but a paid one', async () => {
        useRegistry({ services: { 'stdio-tool': entry() } })
        const result = await installService('agent', 'stdio-tool', { TOOL_KEY: 'second' }, undefined, undefined, { newInstance: true })

        expect(result.key).toMatch(/^stdio-tool@[a-z0-9]{6}$/)
        expect(vi.mocked(compileService).mock.calls[0][5]).toMatchObject({ key: result.key, label: 'Stdio Tool 2' })
    })

    it('ignores newInstance on a paid app', async () => {
        useRegistry({ services: {} })
        paidApps.plan = 'lifetime'
        const result = await installService('agent', 'whatsapp-pro', {}, undefined, undefined, { newInstance: true })

        expect(result.key).toBe('whatsapp-pro')
        expect(vi.mocked(compileService).mock.calls[0][5]).toBeUndefined()
    })

    it('reinstalls the base account when an instance key names a paid app', async () => {
        useRegistry({ services: {} })
        paidApps.plan = 'lifetime'
        const result = await installService('agent', 'whatsapp-pro@abc123')

        expect(result.key).toBe('whatsapp-pro')
        expect(vi.mocked(compileService).mock.calls[0][5]).toBeUndefined()
    })

    it('reinstalls an existing extra account under its key and keeps its label', async () => {
        useRegistry({ services: { gmail: entry(), 'gmail@k3x9ab': entry({ instanceId: 'k3x9ab', label: 'ops@acme.com' }) } })
        const result = await installService('agent', 'gmail@k3x9ab')

        expect(result.key).toBe('gmail@k3x9ab')
        expect(vi.mocked(compileService).mock.calls[0][5]).toEqual({ key: 'gmail@k3x9ab', instanceId: 'k3x9ab', label: 'ops@acme.com' })
    })
})

// RER-28: a Buffer key Buffer refuses was installed as "configured", and the coworker met the 401 at its first run.
describe('installService with a key the app refuses', () => {
    const KEY = { BUFFER_KEY: 'not-a-real-buffer-key' }
    const compiledBuffer = { toolNames: ['buffer'], oauth: null, managed: null, composio: null, app: null }
    const refused = { name: 'buffer', status: 'needs_auth' as const, transport: 'http' as const, toolCount: 0, error: 'Unauthorized: Invalid or expired token (HTTP 401)' }

    beforeEach(() => {
        vi.mocked(compileService).mockResolvedValue(compiledBuffer)
        useRegistry({ services: { buffer: entry({ mcpServers: ['buffer'], envKeys: ['RERUN_SVC_BUFFER_BUFFER_KEY'], skills: ['buffer-usage'] }) } })
    })

    afterEach(() => {
        vi.mocked(compileService).mockResolvedValue({ toolNames: [], oauth: null, managed: null, composio: { toolkit: 'gmail', serverName: 'gmail' }, app: null })
        vi.mocked(getMcpServerStatuses).mockResolvedValue([])
        vi.mocked(supportsVault).mockResolvedValue(false)
    })

    it('refuses the install, takes the server back off the coworker and leaves the app to configure', async () => {
        vi.mocked(getMcpServerStatuses).mockResolvedValue([refused])

        const install = installService('agent', 'buffer', KEY)

        await expect(install).rejects.toBeInstanceOf(AppError)
        await expect(install).rejects.toMatchObject({ code: 'serviceKeyRejected', params: { name: 'Buffer' } })
        expect(getMcpServerStatuses).toHaveBeenCalledWith({}, 'engine-agent', ['buffer'])
        expect(vi.mocked(decompileService).mock.calls[0][2]).toMatchObject({ mcpServers: ['buffer'], envKeys: ['RERUN_SVC_BUFFER_BUFFER_KEY'] })
        expect(upsertRegistryEntry).toHaveBeenLastCalledWith({}, 'engine-agent', 'buffer', expect.objectContaining({ status: 'needs_config', mcpServers: [], envKeys: [] }))
    })

    it('installs a key the app accepts', async () => {
        vi.mocked(getMcpServerStatuses).mockResolvedValue([{ name: 'buffer', status: 'connected', transport: 'http', toolCount: 12 }])

        await expect(installService('agent', 'buffer', KEY)).resolves.toMatchObject({ status: 'installed', key: 'buffer', test: { outcome: 'passed', toolCount: 12 } })
        expect(decompileService).not.toHaveBeenCalled()
    })

    // RER-549: only a 401 refused a key; a 403, a header fetch cannot send or any other failure said "connected".
    it.each([
        ['a key missing a permission', 'Streamable HTTP error: Error POSTing to endpoint: forbidden (HTTP 403)', 'serviceKeyForbidden'],
        ['any other failure', 'Streamable HTTP error: Error POSTing to endpoint: bad request (HTTP 400)', 'serviceConnectionFailed'],
        ['a key fetch cannot put in a header', "Cannot convert argument to a ByteString because the character at index 7 has a value of 8226", 'serviceKeyMasked'],
    ])('refuses %s and takes the install back', async (_, error, code) => {
        vi.mocked(getMcpServerStatuses).mockResolvedValue([{ name: 'buffer', status: 'error', transport: 'http', toolCount: 0, error }])

        await expect(installService('agent', 'buffer', KEY)).rejects.toMatchObject({ code, params: { name: 'Buffer' } })
        expect(upsertRegistryEntry).toHaveBeenLastCalledWith({}, 'engine-agent', 'buffer', expect.objectContaining({ status: 'needs_config', mcpServers: [], envKeys: [] }))
    })

    it('refuses a masked key before it is stored or dialed', async () => {
        await expect(installService('agent', 'buffer', { BUFFER_KEY: '••••••••abcd' })).rejects.toMatchObject({ code: 'serviceKeyMasked', params: { name: 'Buffer' } })
        expect(compileService).not.toHaveBeenCalled()
        expect(getMcpServerStatuses).not.toHaveBeenCalled()
    })

    it.each([
        ['does not answer in time', 'no answer within 15s'],
        ['answers 503', 'Streamable HTTP error: Error POSTing to endpoint: Service Unavailable (HTTP 503)'],
        ['rate-limits the test', 'Streamable HTTP error: Error POSTing to endpoint: Too Many Requests (HTTP 429)'],
        ['sits behind a Cloudflare that cannot reach it', 'Streamable HTTP error: Error POSTing to endpoint: error code: 522 (HTTP 522)'],
        ['cannot be reached at its own address', 'fetch failed (ENOTFOUND)'],
    ])('keeps the key when the app %s: an outage says nothing about the key', async (_, error) => {
        vi.mocked(getMcpServerStatuses).mockResolvedValue([{ name: 'buffer', status: 'error', transport: 'http', toolCount: 0, error }])

        await expect(installService('agent', 'buffer', KEY)).resolves.toMatchObject({ status: 'installed', test: { outcome: 'outage' } })
        expect(decompileService).not.toHaveBeenCalled()
    })

    type Statuses = () => ReturnType<typeof getMcpServerStatuses>
    it.each<[string, Statuses]>([
        ['an engine without the status route', async () => null],
        ['an engine that does not answer', async () => Promise.reject(new Error('fetch failed'))],
    ])('keeps the install untested on %s', async (_, statuses) => {
        vi.mocked(getMcpServerStatuses).mockImplementation(statuses)

        const result = await installService('agent', 'buffer', KEY)
        expect(result).toMatchObject({ status: 'installed' })
        expect(result).not.toHaveProperty('test')
        expect(decompileService).not.toHaveBeenCalled()
    })

    it('dials nothing for a sign-in method', async () => {
        await installService('agent', 'gmail')

        expect(getMcpServerStatuses).not.toHaveBeenCalled()
    })

    it.each([
        ['a remote server that takes no key', 'public-mcp', {}],
        ['an optional key left blank', 'optional-key', { OPTIONAL_KEY: ' ' }],
    ])('dials nothing for %s', async (_, slug, values) => {
        await installService('agent', slug, values)

        expect(getMcpServerStatuses).not.toHaveBeenCalled()
    })

    it('removes an account the install had just added, so a retry leaves no account to configure behind', async () => {
        useRegistry({ services: {} })
        vi.mocked(getMcpServerStatuses).mockResolvedValue([refused])

        const install = installService('agent', 'linear-key', { LINEAR_KEY: 'wrong' }, undefined, undefined, { newInstance: true })

        await expect(install).rejects.toMatchObject({ code: 'serviceKeyRejected', params: { name: 'Linear' } })
        expect(removeRegistryEntry).toHaveBeenCalledWith({}, 'engine-agent', expect.stringMatching(/^linear-key@[a-z0-9]{6}$/))
        expect(upsertRegistryEntry).not.toHaveBeenCalled()
    })

    it('dials nothing for a server it would have to start', async () => {
        await installService('agent', 'stdio-tool', { TOOL_KEY: 'x' })

        expect(getMcpServerStatuses).not.toHaveBeenCalled()
    })

    it('empties the Vault item and leaves it to configure', async () => {
        useRegistry({ services: {} })
        vi.mocked(supportsVault).mockResolvedValue(true)
        vi.mocked(compileIntoVault).mockResolvedValue({ ...compiledBuffer, item: { id: 'item-1', envKeys: ['RERUN_SVC_BUFFER_BUFFER_KEY'] } } as never)
        vi.mocked(getMcpServerStatuses).mockResolvedValue([refused])

        await expect(installService('agent', 'buffer', KEY)).rejects.toMatchObject({ code: 'serviceKeyRejected' })
        expect(updateVaultItemEnv).toHaveBeenCalledWith({}, 'item-1', { remove: ['RERUN_SVC_BUFFER_BUFFER_KEY'] })
        expect(patchVaultItem).toHaveBeenCalledWith({}, 'item-1', { status: 'needs_config', mcpServers: [], skills: [] })
        expect(decompileService).not.toHaveBeenCalled()
        expect(deleteVaultItem).not.toHaveBeenCalled()
    })

    it('deletes the Vault item of an account the install had just added', async () => {
        useRegistry({ services: {} })
        vi.mocked(supportsVault).mockResolvedValue(true)
        vi.mocked(compileIntoVault).mockResolvedValue({ ...compiledBuffer, item: { id: 'item-1', envKeys: ['RERUN_SVC_LINEAR_KEY_LINEAR_KEY'] } } as never)
        vi.mocked(getMcpServerStatuses).mockResolvedValue([refused])

        await expect(installService('agent', 'linear-key', { LINEAR_KEY: 'wrong' }, undefined, undefined, { newInstance: true })).rejects.toMatchObject({ code: 'serviceKeyRejected' })
        expect(deleteVaultItem).toHaveBeenCalledWith({}, 'item-1')
        expect(patchVaultItem).not.toHaveBeenCalled()
        expect(updateVaultItemEnv).not.toHaveBeenCalled()
    })
})

// RER-317: a Client ID and secret of a Dev Dashboard app not installed on the store were saved as connected,
// and Shopify only said app_not_installed at the coworker's first call.
describe('installService of Shopify with a Client ID and secret', () => {
    const CREDENTIALS = { SHOPIFY_CLIENT_ID: 'client-id', SHOPIFY_CLIENT_SECRET: 'shpss_secret', MYSHOPIFY_DOMAIN: 'walking-store.myshopify.com' }

    beforeEach(() => {
        useRegistry({ services: {} })
        vi.mocked(compileService).mockResolvedValue({ toolNames: ['shopify'], oauth: null, managed: null, composio: null, app: null })
    })

    afterEach(() => {
        vi.mocked(compileService).mockResolvedValue({ toolNames: [], oauth: null, managed: null, composio: { toolkit: 'gmail', serverName: 'gmail' }, app: null })
        vi.mocked(supportsVault).mockResolvedValue(false)
    })

    it.each([
        ['on the coworker', false],
        ['in the Vault', true],
    ])('refuses an app not installed on the store and saves nothing %s', async (_, vault) => {
        vi.mocked(supportsVault).mockResolvedValue(vault)
        vi.mocked(fetchPublic).mockResolvedValue(new Response('Oauth error app_not_installed: The application is not installed on this shop.', { status: 400 }))

        await expect(installService('agent', 'shopify', CREDENTIALS, 'client_credentials')).rejects.toMatchObject({ code: 'shopifyAppNotInstalled', params: { domain: 'walking-store.myshopify.com' } })
        expect(vi.mocked(fetchPublic).mock.calls[0][0]).toBe('https://walking-store.myshopify.com/admin/oauth/access_token')
        expect(compileService).not.toHaveBeenCalled()
        expect(compileIntoVault).not.toHaveBeenCalled()
        expect(upsertRegistryEntry).not.toHaveBeenCalled()
    })

    it('installs credentials Shopify exchanges for a token', async () => {
        vi.mocked(fetchPublic).mockResolvedValue(new Response(JSON.stringify({ access_token: 'shpat_x' }), { status: 200 }))

        await expect(installService('agent', 'shopify', CREDENTIALS, 'client_credentials')).resolves.toMatchObject({ status: 'installed', key: 'shopify' })
    })

    it('saves the store domain the way it was checked', async () => {
        vi.mocked(fetchPublic).mockResolvedValue(new Response(JSON.stringify({ access_token: 'shpat_x' }), { status: 200 }))

        await installService('agent', 'shopify', { ...CREDENTIALS, MYSHOPIFY_DOMAIN: ' https://Walking-Store.myshopify.com/ ' }, 'client_credentials')

        expect(vi.mocked(compileService).mock.calls[0][2]).toEqual(CREDENTIALS)
    })

    it('asks Shopify nothing for an access token', async () => {
        await expect(installService('agent', 'shopify', { SHOPIFY_ACCESS_TOKEN: 'shpat_x', MYSHOPIFY_DOMAIN: 'walking-store.myshopify.com' }, 'default')).resolves.toMatchObject({ status: 'installed' })
        expect(fetchPublic).not.toHaveBeenCalled()
    })
})

describe('getServiceDetails', () => {
    it('describes the addressed account and lists every account of the app', async () => {
        useRegistry({ services: { 'gmail@k3x9ab': entry({ status: 'needs_auth', label: 'Gmail 2', installedAt: '2026-10-02' }), gmail: entry() } })
        const details = await getServiceDetails('agent', 'gmail@k3x9ab')

        expect(details).toMatchObject({ key: 'gmail@k3x9ab', slug: 'gmail', label: 'Gmail 2', installStatus: 'needs_auth', multiInstance: true })
        expect(details.instances).toEqual([
            { key: 'gmail', status: 'active' },
            { key: 'gmail@k3x9ab', status: 'needs_auth', label: 'Gmail 2' },
        ])
    })
    // Gmail has no auth config in the unbranded project: hidden in a white label workspace, yet the
    // coworker that holds it still opens it, to remove it or to hear why it no longer signs in.
    it('opens an app the edition hides only for the coworker that holds it', async () => {
        vi.stubEnv('COMPOSIO_WHITE_LABEL_API_KEY', 'neutral-key')
        brands.set(7, 'org-1')
        const inAgency = { conn: { workspaceId: 7 }, engineAgentId: 'engine-agent' } as never
        try {
            vi.mocked(resolveAgentTarget).mockResolvedValueOnce(inAgency).mockResolvedValueOnce(inAgency)
            useRegistry({ services: { gmail: entry() } })
            await expect(getServiceDetails('agent', 'gmail')).resolves.toMatchObject({ slug: 'gmail', installStatus: 'active' })

            vi.mocked(resolveAgentTarget).mockResolvedValueOnce(inAgency).mockResolvedValueOnce(inAgency)
            useRegistry({ services: {} })
            await expect(getServiceDetails('agent', 'gmail')).rejects.toThrow('Service not found: gmail')
        } finally {
            brands.clear()
            vi.unstubAllEnvs()
        }
    })
})

describe('installedFromRegistry', () => {
    it('lists one row per account, the base one first', async () => {
        const rows = await installedFromRegistry({ services: { 'gmail@k3x9ab': entry({ label: 'Gmail 2', installedAt: '2026-10-02' }), notion: entry(), gmail: entry() } })

        expect(rows.map(r => [r.key, r.slug, r.label])).toEqual([
            ['gmail', 'gmail', undefined],
            ['gmail@k3x9ab', 'gmail', 'Gmail 2'],
            ['notion', 'notion', undefined],
        ])
        expect(rows[1].instanceId).toBe('k3x9ab')
    })
})

// The coworker's own registry keeps the status its last pick wrote; the accounts it holds are read live,
// by the list, the details and the search alike.
describe('listCatalogServices', () => {
    const orders = (calls: readonly { method: string; args: unknown[] }[]) => calls.filter(call => call.method === 'order').map(call => call.args)

    it('reads a page of the enabled services of a category, by category, then name, then slug', async () => {
        const db = withServiceRole(fakeSupabase(catalog))
        const results = await listCatalogServices({ category: 'productivity', limit: 2, offset: 4 })

        const [read] = db.chainsOn('services')
        expect(read.filter(call => call.method === 'eq').map(call => call.args)).toEqual([
            ['enabled', true],
            ['category', 'productivity'],
        ])
        expect(orders(read)).toEqual([
            ['category', { ascending: true }],
            ['name', { ascending: true }],
            ['slug', { ascending: true }],
        ])
        expect(read.find(call => call.method === 'range')?.args).toEqual([4, 5])
        expect(results.map(r => r.slug)).toEqual(['gmail', 'notion', 'whatsapp-pro'])
        expect(results.every(r => !r.installed)).toBe(true)
    })

    it('reads every category from the first page when none is given', async () => {
        const db = withServiceRole(fakeSupabase(catalog))
        await listCatalogServices()

        const [read] = db.chainsOn('services')
        expect(read.filter(call => call.method === 'eq').map(call => call.args)).toEqual([['enabled', true]])
        expect(read.find(call => call.method === 'range')?.args).toEqual([0, 59])
    })

    // A page short of a hidden app would read as the last one, and the browse would stop there.
    it('leaves the apps of `except` out in the query, so the page keeps its size', async () => {
        const db = withServiceRole(fakeSupabase(catalog))
        await listCatalogServices({ limit: 2, except: ['typeform', 'nifty'] })

        const [read] = db.chainsOn('services')
        expect(read.find(call => call.method === 'not')?.args).toEqual(['slug', 'in', '(typeform,nifty)'])
    })

    // Typeform signs in through Rerun's own app on the classic cloud, through Composio in white label.
    it('says how to connect an app with the ways the edition offers alone', async () => {
        vi.stubEnv('COMPOSIO_WHITE_LABEL_API_KEY', 'neutral-key')
        const server = { name: 'typeform', transport: 'http', url: 'https://rerun.test/api/mcp/typeform' }
        const manifest = {
            slug: 'typeform',
            name: 'Typeform',
            authMethods: [
                { id: 'managed', label: 'Connect', kind: 'managed', recommended: true, managed: { provider: 'typeform' }, mcpServers: [server] },
                { id: 'composio', label: 'Connect', kind: 'composio', recommended: true, composio: { toolkit: 'typeform', whiteLabelAuthConfigId: 'ac_neutral', allowedTools: [] }, mcpServers: [server] },
            ],
        }
        withServiceRole(fakeSupabase(table => (table === 'services' ? { data: [{ slug: 'typeform', name: 'Typeform', icon: null, category: 'productivity', summary: '', manifest, verified: true }] } : undefined)))
        try {
            const [classic] = await listCatalogServices()
            const [whiteLabel] = await listCatalogServices({ edition: 'white_label' })

            expect(classic).toMatchObject({ thirdParty: false })
            expect(classic.setupReason).not.toMatch(/several ways/i)
            expect(whiteLabel).toMatchObject({ thirdParty: true })
            expect(whiteLabel.setupReason).not.toMatch(/several ways/i)
        } finally {
            vi.unstubAllEnvs()
        }
    })
})

describe('searchServices', () => {
    it('shows an app installed while only an extra account is left', async () => {
        useRegistry({ services: { 'gmail@k3x9ab': entry() } })
        const { results } = await searchServices('agent')

        expect(results.find(r => r.slug === 'gmail')).toMatchObject({ installStatus: 'active', installed: true, multiInstance: true })
    })

    // RER-575: a coworker read « waiting for the account owner to sign in » next to its working Gmail
    // and told the user the connection was unverified.
    it('says an app already connected is ready, never that it waits for a sign-in', async () => {
        useRegistry({ services: { gmail: entry() } })
        const { results } = await searchServices('agent')

        expect(results.find(r => r.slug === 'gmail')).toMatchObject({ installStatus: 'active', setup: 'active', setupReason: 'Installed and signed in, its tools are ready.' })
    })

    it('still tells what installing an app it does not hold would ask for', async () => {
        useRegistry({ services: {} })
        const { results } = await searchServices('agent')

        expect(results.find(r => r.slug === 'gmail')).toMatchObject({ installStatus: null, setup: 'needs_auth' })
    })
})

describe('uninstallService', () => {
    it('leaves the skills another account still lists and removes only its own entry', async () => {
        useRegistry({ services: { gmail: entry({ skills: ['gmail-usage'] }), 'gmail@k3x9ab': entry({ skills: ['gmail-usage'] }) } })
        await uninstallService('agent', 'gmail@k3x9ab')

        expect(vi.mocked(decompileService).mock.calls[0][3]).toEqual({ keepSkills: new Set(['gmail-usage']) })
        expect(vi.mocked(removeRegistryEntry)).toHaveBeenCalledWith({}, 'engine-agent', 'gmail@k3x9ab')
        expect(upsertRegistryEntry).not.toHaveBeenCalled()
    })
})

describe('resetServiceConnection', () => {
    const app = { appSlug: 'whatsapp', serverName: 'whatsapp_pro' }

    it('keeps a paid app as it is while its coworker still holds accounts, its connector brought in line with them', async () => {
        useRegistry({ services: { 'whatsapp-pro': entry({ status: 'needs_auth', app }) } })
        vi.mocked(syncAppConnector).mockResolvedValue(2)

        await expect(resetServiceConnection('agent', 'whatsapp-pro')).resolves.toEqual({ mode: 'auth', app })
        expect(vi.mocked(syncAppConnector).mock.calls.at(-1)?.slice(1)).toEqual(['agent', 'whatsapp'])
        expect(upsertRegistryEntry).not.toHaveBeenCalled()
    })

    it('sends a coworker with no account back to the picker', async () => {
        useRegistry({ services: { 'whatsapp-pro': entry({ status: 'active', app: { ...app, accountLabel: 'Shop' } }) } })
        vi.mocked(syncAppConnector).mockResolvedValue(0)

        await expect(resetServiceConnection('agent', 'whatsapp-pro')).resolves.toEqual({ mode: 'auth', app })
        expect(vi.mocked(upsertRegistryEntry).mock.calls[0][3]).toMatchObject({ status: 'needs_auth', app })
        expect(vi.mocked(upsertRegistryEntry).mock.calls[0][3].app).not.toHaveProperty('accountLabel')
    })
})

// A member who only uses the Box still sees the coworker's apps, and changes none of them.
describe('access level', () => {
    const MEMBER = { kind: 'user', userId: 'user-1', workspaceId: 7, role: 'member', boxScope: 'all' } as const

    beforeEach(() => {
        vi.mocked(resolveAgentTarget).mockClear()
        useRegistry({ services: { gmail: entry() } })
    })

    it('reads the installed apps at use', async () => {
        await listInstalledServices('agent', MEMBER)
        await searchServices('agent', undefined, undefined, MEMBER)
        await getServiceDetails('agent', 'gmail', MEMBER).catch(() => null)

        for (const call of vi.mocked(resolveAgentTarget).mock.calls) expect(call).toEqual(['agent', 'use', MEMBER])
    })

    it('asks manage to install, reset, authorize or uninstall', async () => {
        await uninstallService('agent', 'gmail', MEMBER)
        await resetServiceConnection('agent', 'gmail', MEMBER)
        await markServiceAuthorized('agent', 'gmail', MEMBER)

        expect(vi.mocked(resolveAgentTarget).mock.calls).toEqual([
            ['agent', 'manage', MEMBER],
            ['agent', 'manage', MEMBER],
            ['agent', 'manage', MEMBER],
        ])
    })

    it('runs a hub call from the engine as the workspace itself', async () => {
        await dispatchHubTool('agent', 'service_list_installed', {}, 7)

        expect(resolveAgentTarget).toHaveBeenCalledWith('agent', 'use', { kind: 'workspace', workspaceId: 7 })
    })
})

describe('search_docs', () => {
    it('answers a coworker out of the Rerun documentation', async () => {
        const answer = { documentation: 'https://docs.rerun.build', passages: [{ title: 'Triggers', url: 'https://docs.rerun.build/agents/triggers', text: 'A webhook trigger…' }] }
        vi.mocked(searchDocs).mockResolvedValue(answer)

        await expect(dispatchHubTool('agent', 'search_docs', { query: 'webhook trigger' }, 7)).resolves.toEqual(answer)
        expect(searchDocs).toHaveBeenCalledWith('webhook trigger', RERUN_BRAND)
        expect(resolveAgentTarget).not.toHaveBeenCalled()
    })

    it('refuses a search without a query', async () => {
        await expect(dispatchHubTool('agent', 'search_docs', {}, 7)).rejects.toThrow('query')
        expect(searchDocs).not.toHaveBeenCalled()
    })
})

describe('markComposioAuthorized', () => {
    const gmailEntry = (over: Partial<RegistryEntry> = {}) => entry({ status: 'needs_auth', composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_old', accountLabel: 'a@example.com' }, label: 'a@example.com', ...over })

    it('names the account after the email its sign-in read', async () => {
        useRegistry({ services: { gmail: gmailEntry() } })
        await markComposioAuthorized('agent', 'gmail', 'ca_new', 'b@example.com')

        expect(vi.mocked(upsertRegistryEntry).mock.calls[0][3]).toMatchObject({ status: 'active', label: 'b@example.com', composio: { connectedAccountId: 'ca_new', accountLabel: 'b@example.com' } })
    })

    it('drops the email of the account it replaced when the new one cannot be named', async () => {
        useRegistry({ services: { gmail: gmailEntry() } })
        await markComposioAuthorized('agent', 'gmail', 'ca_new')

        const written = vi.mocked(upsertRegistryEntry).mock.calls[0][3]
        expect(written).not.toHaveProperty('label')
        expect(written.composio).not.toHaveProperty('accountLabel')
        expect(patchVaultItem).not.toHaveBeenCalled()
    })

    it('clears it on the Vault entry the coworker borrows, which a registry write cannot', async () => {
        useRegistry({ services: { gmail: gmailEntry({ vaultItemId: 'item-1' }) } })
        await markComposioAuthorized('agent', 'gmail', 'ca_new')

        expect(patchVaultItem).toHaveBeenCalledWith({}, 'item-1', { label: null })
    })

    it('keeps a numbered name when the new account cannot be named', async () => {
        useRegistry({ services: { 'gmail@k3x9ab': gmailEntry({ label: 'Gmail 2', composio: { toolkit: 'gmail', serverName: 'gmail-k3x9ab' } }) } })
        await markComposioAuthorized('agent', 'gmail@k3x9ab', 'ca_new')

        expect(vi.mocked(upsertRegistryEntry).mock.calls[0][3]).toMatchObject({ label: 'Gmail 2' })
        expect(patchVaultItem).not.toHaveBeenCalled()
    })
})
