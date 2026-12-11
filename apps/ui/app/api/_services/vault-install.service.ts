import 'server-only'

import { paidAppFlags } from '@rerun/cloud/apps.server'
import { bestEffort, mcpPlaceholderNames, type SecretVaultTarget, type VaultItemSummary, slugify, VAULT_ENTRY_NAME_MAX } from '@rerun/contracts'

import { AccessDeniedError, signerIdOf, type Actor } from '@/app/api/_auth/access'
import { appInfo } from '@/lib/apps/catalog'
import { asksForSignIn } from '@/lib/mcp-oauth'
import { APP_SLUGS, isAppSlug, type AppSlug } from '@/lib/apps/types'
import { attachVaultItem, createVaultItem, deleteVaultItem, deleteVaultToken, getVaultItem, getVaultItemMcpStatuses, listVaultItems, patchVaultItem, putVaultItemHealth, updateVaultItemEnv } from '@/lib/engine/vault-client'
import { appTarget, getMethod, goesThroughThirdParty, missingRequiredInputs, serviceManifestSchema, takesSeveralAccounts, type AuthMethod } from '@/lib/services/manifest'
import type { ConnectionTest } from '@/lib/services/connection-test'
import { sanitizeIlike } from '@/lib/search/ilike'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll, selectMany } from '@/supabase/supabase-helpers'
import { nextServiceInstance } from '@/lib/services/instances'
import { checkFileCredentials } from '@/lib/services/file-credentials'
import { checkShopifyCredentials } from '@/lib/services/shopify-credentials'
import type { AuthMethodSummary, ComposioTarget, ManagedTarget, OAuthTarget } from '@/lib/services/types'
import { VAULT_METHOD_KINDS, compileIntoVault } from '@/lib/vault/install'
import { assertCanAdd, assertCanChangeItem, assertManagesCoworker, recordVaultAdded, requireAdmin, rethrowConflict, vaultContext } from './vault.service'
import { loadManifest, loadWorkspaceManifest, toAuthMethodSummaries } from './services.service'
import { assertSignInConfigured } from './vault-sign-in.service'
import { composioProjectOf } from '@/lib/composio/project'
import { type Edition, manifestForEdition, workspaceEdition } from '@/lib/services/editions'
import { refuseMaskedKey, testConnection } from './connection-test.service'
import type { EngineConnection } from '@/lib/engine/types'

export type VaultAddResult =
    | { status: 'installed'; item: VaultItemSummary; test?: ConnectionTest }
    | { status: 'needs_config'; item: VaultItemSummary; authMethods: AuthMethodSummary[]; authMethodId: string }
    | { status: 'needs_auth'; item: VaultItemSummary; oauth?: OAuthTarget; managed?: ManagedTarget; composio?: ComposioTarget }

export type AddVaultServiceInput = {
    slug: string
    values?: Record<string, string>
    authMethodId?: string
    // The hub's ids of the coworkers to attach it to; none leaves it in the Vault for later.
    agentIds?: string[]
}

function resultOf(item: VaultItemSummary, manifestMethods: AuthMethodSummary[], test: ConnectionTest | null = null): VaultAddResult {
    if (item.status === 'needs_config') return { status: 'needs_config', item, authMethods: manifestMethods, authMethodId: item.authMethodId ?? '' }
    if (item.status === 'needs_auth' && item.oauth) return { status: 'needs_auth', item, oauth: item.oauth }
    if (item.status === 'needs_auth' && item.managed) return { status: 'needs_auth', item, managed: { provider: item.managed.provider, serverName: item.managed.serverName } }
    if (item.status === 'needs_auth' && item.composio) return { status: 'needs_auth', item, composio: { toolkit: item.composio.toolkit, serverName: item.composio.serverName } }
    return { status: 'installed', item, ...(test ? { test } : {}) }
}

const typedKey = (method: AuthMethod, values: Record<string, string>) => method.kind === 'key' && method.inputs.some(input => input.secret && values[input.key]?.trim())

// The key just stored in an entry, dialed with the entry's own variables before any coworker draws
// on it. `undo` takes back what the call stored when the app refuses it.
async function testVaultEntry(conn: EngineConnection, name: string, item: VaultItemSummary, custom: boolean, { undo, waitForSignIn }: Pick<Parameters<typeof testConnection>[0], 'undo' | 'waitForSignIn'>): Promise<ConnectionTest | null> {
    const servers = item.mcpServers.filter(server => server.url).map(server => ({ name: server.name, url: server.url }))
    return testConnection({
        name,
        custom,
        servers,
        waitForSignIn,
        probe: () =>
            getVaultItemMcpStatuses(
                conn,
                item.id,
                servers.map(server => server.name),
            ),
        undo,
    })
}

async function emptyVaultEntry(conn: EngineConnection, item: VaultItemSummary): Promise<void> {
    await updateVaultItemEnv(conn, item.id, { remove: item.envKeys })
    await patchVaultItem(conn, item.id, { status: 'needs_config', mcpServers: [], skills: [] })
}

// A catalog app added from the Vault itself: compiled once, signed in once, then attached to the
// coworkers picked. A second account of an app that takes several gets its own instance, so both can
// sit on one coworker; any other app can be added twice, for different coworkers.
export async function addVaultService(input: AddVaultServiceInput, actor?: Actor): Promise<VaultAddResult> {
    const ctx = await vaultContext(actor)
    await assertCanAdd(ctx.actor)
    const coworkers = await Promise.all((input.agentIds ?? []).map(id => assertManagesCoworker(ctx, id)))
    const manifest = await loadWorkspaceManifest(input.slug, ctx.actor.workspaceId)
    if (!manifest) throw new Error(`Service not found: ${input.slug}`)
    const method = getMethod(manifest, input.authMethodId)
    if (!VAULT_METHOD_KINDS.has(method.kind)) throw new AccessDeniedError('vaultMethodUnsupported')
    assertSignInConfigured(manifest, method, await composioProjectOf(ctx.actor.workspaceId))

    const sameApp = (await listVaultItems(ctx.conn)).filter(item => item.slug === manifest.slug)
    const instance = sameApp.length > 0 ? nextServiceInstance(manifest, sameApp) : null
    const createdBy = signerIdOf(ctx.actor)
    const values = input.values ?? {}

    let item: VaultItemSummary
    let test: ConnectionTest | null = null
    if (method.kind === 'key') refuseMaskedKey(manifest.name, method.inputs.filter(input => input.secret).map(input => values[input.key]))
    if (missingRequiredInputs(method, values).length > 0) {
        item = await createVaultItem(ctx.conn, {
            kind: 'service',
            slug: manifest.slug,
            name: manifest.name,
            status: 'needs_config',
            authMethodId: method.id,
            ...(instance ? { instanceId: instance.instanceId, label: instance.label } : {}),
            createdBy,
        })
    } else {
        const checked = await checkFileCredentials(manifest, method, await checkShopifyCredentials(manifest.slug, method.id, values), async () => ctx.conn)
        const compiled = (await rethrowConflict(ctx, () => compileIntoVault({ conn: ctx.conn, manifest, values: checked, authMethodId: method.id, instance: instance ?? undefined, createdBy }))).item
        item = compiled
        if (typedKey(method, checked))
            test = await testVaultEntry(ctx.conn, manifest.name, compiled, false, {
                undo: async () => {
                    await deleteVaultItem(ctx.conn, compiled.id)
                },
            })
    }
    for (const coworker of coworkers) item = await rethrowConflict(ctx, () => attachVaultItem(ctx.conn, item.id, coworker.engineAgentId))
    recordVaultAdded(ctx, item)
    return resultOf(item, toAuthMethodSummaries(manifest), test)
}

// The install form of an entry submitted again: new values, another sign-in method. It changes the
// entry for every coworker using it.
export async function reconfigureVaultService(itemId: string, values: Record<string, string>, authMethodId: string | undefined, actor?: Actor): Promise<VaultAddResult> {
    const ctx = await vaultContext(actor)
    const current = await getVaultItem(ctx.conn, itemId)
    await assertCanChangeItem(ctx.actor, current, ctx)
    if (!current.slug) throw new Error('Only a catalog app is configured through its install form')
    const manifest = await loadManifest(current.slug)
    if (!manifest) throw new Error(`Service not found: ${current.slug}`)
    const method = getMethod(manifest, authMethodId ?? current.authMethodId)
    if (!VAULT_METHOD_KINDS.has(method.kind)) throw new AccessDeniedError('vaultMethodUnsupported')
    if (missingRequiredInputs(method, values).length > 0) return { status: 'needs_config', item: current, authMethods: toAuthMethodSummaries(manifest), authMethodId: method.id }
    if (method.kind === 'key') refuseMaskedKey(manifest.name, method.inputs.filter(input => input.secret).map(input => values[input.key]))
    const checked = await checkFileCredentials(manifest, method, await checkShopifyCredentials(manifest.slug, method.id, values), async () => ctx.conn)
    const instance = current.instanceId ? { key: `${current.slug}@${current.instanceId}`, instanceId: current.instanceId, label: current.label } : undefined
    const { item } = await rethrowConflict(ctx, () => compileIntoVault({ conn: ctx.conn, manifest, values: checked, authMethodId: method.id, instance, itemId }))
    const test = typedKey(method, checked) ? await testVaultEntry(ctx.conn, manifest.name, item, false, { undo: () => emptyVaultEntry(ctx.conn, item) }) : null
    return resultOf(item, toAuthMethodSummaries(manifest), test)
}

// `paidApp`: a paid app (LinkedIn Pro, WhatsApp Pro), connected in its own window rather than in the Vault's form.
export type VaultCatalogApp = { slug: string; name: string; icon: string | null; category: string; summary: string; multiInstance: boolean; thirdParty: boolean; authMethods: AuthMethodSummary[]; paidApp?: AppSlug }

const CATALOG_COLUMNS = ['slug', 'name', 'icon', 'category', 'summary', 'manifest'] as const

type CatalogRow = { slug: string; name: string; icon: string | null; category: string; summary: string; manifest: unknown }

// The catalog as the Vault offers it: no coworker to read installs from, and only the sign-in methods
// the Vault holds, plus the paid apps the plan sells.
function toVaultCatalogApps(rows: CatalogRow[], paidApps: Set<AppSlug>, edition: Edition): VaultCatalogApp[] {
    return rows.flatMap(row => {
        const parsed = serviceManifestSchema.safeParse(row.manifest)
        const manifest = parsed.success ? manifestForEdition(parsed.data, edition) : null
        if (!manifest) return []
        const app = { slug: row.slug, name: row.name, icon: row.icon, category: row.category, summary: row.summary, multiInstance: takesSeveralAccounts(manifest), thirdParty: goesThroughThirdParty(manifest.authMethods) }
        const paidApp = manifest.authMethods.map(method => appTarget(method)?.appSlug).find(isAppSlug)
        if (paidApp) return paidApps.has(paidApp) ? [{ ...app, authMethods: [], paidApp }] : []
        const authMethods = toAuthMethodSummaries(manifest).filter(method => VAULT_METHOD_KINDS.has(method.kind))
        if (authMethods.length === 0) return []
        return [{ ...app, authMethods }]
    })
}

export async function vaultCatalog(workspaceId: number, query?: string): Promise<VaultCatalogApp[]> {
    const supabase = createServiceRoleClient()
    const text = sanitizeIlike(query ?? '')
    const pattern = `%${text}%`
    const filters = text ? { enabled: true, or: { name: { ilike: pattern }, slug: { ilike: pattern } } } : { enabled: true }
    const flags = await paidAppFlags()
    const paidApps = APP_SLUGS.filter(slug => flags[slug])
    // Browsed without a query, the paid apps are read on their own and come first, ahead of the catalog by name.
    const pinnedSlugs = text ? [] : paidApps.map(slug => appInfo(slug).serviceSlug)
    const [{ data: page }, { data: pinned }] = await Promise.all([
        selectAll(supabase, 'services', CATALOG_COLUMNS, filters, { column: 'name' }),
        pinnedSlugs.length ? selectMany(supabase, 'services', CATALOG_COLUMNS, { enabled: true, slug: pinnedSlugs }) : Promise.resolve({ data: [] }),
    ])
    const rows = [...(pinned ?? []), ...(page ?? []).filter(row => !pinnedSlugs.includes(row.slug))]
    return toVaultCatalogApps(rows, new Set(paidApps), await workspaceEdition(workspaceId))
}

// What an empty Vault offers first. The catalog is sorted by name, so its own first apps would be
// whatever starts with an A.
const VAULT_POPULAR_SLUGS = ['notion', 'slack', 'hubspot', 'linear', 'github', 'airtable']

export async function vaultPopularApps(workspaceId: number): Promise<VaultCatalogApp[]> {
    const { data } = await selectMany(createServiceRoleClient(), 'services', CATALOG_COLUMNS, { enabled: true, slug: VAULT_POPULAR_SLUGS })
    const apps = toVaultCatalogApps(data ?? [], new Set(), await workspaceEdition(workspaceId))
    return VAULT_POPULAR_SLUGS.flatMap(slug => apps.filter(app => app.slug === slug))
}

export type AddVaultSecretInput = { name: string; key: string; value: string; agentIds?: string[] }

// A free secret: one variable, read by the attached coworkers in their shell. Its value is never
// shown again.
export async function addVaultSecret(input: AddVaultSecretInput, actor?: Actor): Promise<VaultItemSummary> {
    return addVaultSecrets({ name: input.name, env: { [input.key.trim()]: input.value }, agentIds: input.agentIds }, actor)
}

async function addVaultSecrets(input: { name: string; env: Record<string, string>; agentIds?: string[]; sharedWithAll?: boolean }, actor?: Actor): Promise<VaultItemSummary> {
    const ctx = await vaultContext(actor)
    await assertCanAdd(ctx.actor)
    if (input.sharedWithAll) requireAdmin(ctx.actor)
    const coworkers = await Promise.all((input.agentIds ?? []).map(id => assertManagesCoworker(ctx, id)))
    const createdBy = signerIdOf(ctx.actor)
    const item = await rethrowConflict(ctx, () =>
        createVaultItem(ctx.conn, {
            kind: 'secret',
            name: input.name,
            env: input.env,
            agentIds: coworkers.map(c => c.engineAgentId),
            ...(input.sharedWithAll ? { sharedWithAll: true } : {}),
            createdBy,
        }),
    )
    recordVaultAdded(ctx, item)
    return item
}

// The model never reads the names of an entry's variables, so a key it asks to replace is matched by
// name when the entry has it, or taken as the one key of an entry that holds a single one.
async function replaceVaultKeys(entryId: string, values: Record<string, string>, actor: Actor): Promise<VaultItemSummary> {
    const ctx = await vaultContext(actor)
    const current = await getVaultItem(ctx.conn, entryId)
    await assertCanChangeItem(ctx.actor, current, ctx)
    if (current.kind === 'service') throw new AccessDeniedError('vaultKeysUnknown')
    const keys = Object.keys(values)
    const known = keys.every(key => current.envKeys.includes(key))
    const single = !known && keys.length === 1 && current.envKeys.length === 1
    if (!known && !single) throw new AccessDeniedError('vaultKeysUnknown')
    const set = single ? { [current.envKeys[0]]: values[keys[0]] } : values
    const inAddress = new Set(current.mcpServers.flatMap(server => (server.url ? mcpPlaceholderNames(server.url) : [])))
    await updateVaultItemEnv(ctx.conn, entryId, { set: Object.fromEntries(Object.entries(set).map(([key, value]) => [key, inAddress.has(key) ? encodeURIComponent(value) : value])) })
    return getVaultItem(ctx.conn, entryId)
}

// What the Chief of Staff's form typed, sent where it asked, with the rights of the person who typed
// it: the keys of an entry replaced, a custom MCP server whose headers or address they fill, or a new
// secret.
// The share goes in with the creation, never after it: a refusal leaves the form answerable, so an
// entry already kept would come back as a duplicate on the next try.
export async function saveSecretsToVault(target: SecretVaultTarget, values: Record<string, string>, actor: Actor): Promise<VaultItemSummary> {
    if (target.entryId) return replaceVaultKeys(target.entryId, values, actor)
    const { agentIds, sharedWithAll, mcpServer: server } = target
    const filled = server ? [...server.headers, ...(server.params ?? [])].map(place => place.key) : []
    if (server && (filled.some(key => !values[key]) || Object.keys(values).some(key => !filled.includes(key)))) throw new AccessDeniedError('vaultHeaderValueMissing')
    if (!server) return addVaultSecrets({ name: target.name ?? Object.keys(values).join(', '), env: values, agentIds, sharedWithAll }, actor)
    const headers = server.headers.map(({ header, key, prefix }) => ({ name: header, value: prefix ? `${prefix.trim()} ${values[key]}` : values[key] }))
    const query = (server.params ?? []).map(({ param, key }) => ({ name: param, value: values[key] }))
    return addVaultMcp({ name: target.name ?? 'MCP server', url: server.url, headers, query, agentIds, sharedWithAll }, actor)
}

export type AddVaultMcpInput = {
    name: string
    // A remote server, or a command the box starts.
    url?: string
    // Left out, the engine reads it from the address (`/sse` or not).
    transport?: 'sse' | 'http'
    command?: string
    args?: string[]
    // The linked computer the command starts on, by id; null or left out on add, the workspace's
    // machine. Left out on edit, the server keeps the one it had.
    runsOn?: string | null
    // Headers and environment variables whose values are secrets: kept in the entry's `.env`, the
    // server only names them.
    headers?: Array<{ name: string; value: string }>
    env?: Array<{ name: string; value: string }>
    // Parameters of the address that carry a key (`?api_key=…`): kept in the entry's `.env` like a
    // header, the address only names them.
    query?: Array<{ name: string; value: string }>
    agentIds?: string[]
    // Admins only.
    sharedWithAll?: boolean
}

const SERVER_NAME_MAX = 64

// The server name the model sees its tools under: `<name>_<tool>`.
export function vaultServerName(name: string): string {
    return slugify(name, { maxLength: SERVER_NAME_MAX }) || 'mcp'
}

function entryVariable(server: string, key: string): string {
    return `VAULT_${server}_${key}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 120)
}

// Appended as text: `URL.searchParams` would encode the `${…}` the engine resolves.
function withQueryRefs(url: string, refs: Record<string, string>): string {
    const pairs = Object.entries(refs).map(([name, ref]) => `${encodeURIComponent(name)}=${ref}`)
    if (pairs.length === 0) return url
    const hash = url.indexOf('#')
    const [base, fragment] = hash === -1 ? [url, ''] : [url.slice(0, hash), url.slice(hash)]
    return `${base}${base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?'}${pairs.join('&')}${fragment}`
}

// A server that carries its own key, in a header or in its address, is never offered a browser
// sign-in: a 401 from it is that key refused.
function signInUrlOf(url: string | undefined, headers: Record<string, string>): string | null {
    if (!url || Object.keys(headers).length > 0 || mcpPlaceholderNames(url).length > 0) return null
    return url
}

// A custom MCP server: its secret headers go to the entry's `.env`, and a remote one with no key of
// its own is offered a browser sign-in. One that turns a call without a token away starts signed out,
// so the Vault asks for that sign-in instead of calling it connected.
export async function addVaultMcp(input: AddVaultMcpInput, actor?: Actor): Promise<VaultItemSummary> {
    return (await addTestedVaultMcp(input, actor)).item
}

// A remote server is dialed once created, unless it waits on a browser sign-in: an address nobody
// answers at or a header it refuses takes the entry back, so nothing broken looks connected.
export async function addTestedVaultMcp(input: AddVaultMcpInput, actor?: Actor): Promise<{ item: VaultItemSummary; test: ConnectionTest | null }> {
    const ctx = await vaultContext(actor)
    await assertCanAdd(ctx.actor)
    if (input.sharedWithAll) requireAdmin(ctx.actor)
    const coworkers = await Promise.all((input.agentIds ?? []).map(id => assertManagesCoworker(ctx, id)))
    const url = input.url?.trim()
    const command = input.command?.trim()
    if (!url === !command) throw new AccessDeniedError('vaultMcpTarget')
    const serverName = vaultServerName(input.name)
    const env: Record<string, string> = {}
    const toVariables = (pairs: Array<{ name: string; value: string }> = []) => {
        const refs: Record<string, string> = {}
        for (const { name, value } of pairs) {
            if (!name.trim() || !value) continue
            const variable = entryVariable(serverName, name)
            env[variable] = value
            refs[name.trim()] = `\${${variable}}`
        }
        return refs
    }
    const headers = toVariables(input.headers)
    const serverEnv = toVariables(input.env)
    // The engine puts a variable into the address as it is: a key of the address is kept encoded.
    const address = url ? withQueryRefs(url, toVariables((input.query ?? []).map(({ name, value }) => ({ name, value: encodeURIComponent(value) })))) : undefined
    const server = { name: serverName, ...(address ? { url: address, ...(input.transport ? { transport: input.transport } : {}) } : { command, args: input.args ?? [], ...(input.runsOn ? { runsOn: input.runsOn } : {}) }), headers, ...(Object.keys(serverEnv).length > 0 ? { env: serverEnv } : {}) }
    // Only a header has to fit what fetch can send; a variable of a command may hold any character.
    if (url) refuseMaskedKey(input.name, [...(input.headers ?? []), ...(input.query ?? [])].map(pair => pair.value))
    const signInUrl = signInUrlOf(address, headers)
    const signInFirst = signInUrl ? await asksForSignIn(signInUrl) : false
    const createdBy = signerIdOf(ctx.actor)
    let item = await rethrowConflict(ctx, () =>
        createVaultItem(ctx.conn, {
            kind: 'mcp',
            name: input.name,
            mcpServers: [server],
            ...(signInUrl ? { oauth: { serverName, url: signInUrl } } : {}),
            ...(signInFirst ? { status: 'needs_auth' as const } : {}),
            env,
            agentIds: coworkers.map(c => c.engineAgentId),
            ...(input.sharedWithAll ? { sharedWithAll: true } : {}),
            createdBy,
        }),
    )
    // A server the test turns away is taken back and throws: only one kept is logged.
    const created = item
    const test =
        !url || signInFirst
            ? null
            : await testVaultEntry(ctx.conn, input.name, item, true, {
                  undo: async () => {
                      await deleteVaultItem(ctx.conn, created.id)
                  },
                  // Called without a key, the server wants one: it waits on the sign-in offered.
                  ...(signInUrl ? { waitForSignIn: async () => void (item = await patchVaultItem(ctx.conn, created.id, { status: 'needs_auth' })) } : {}),
              })
    recordVaultAdded(ctx, item)
    return { item, test }
}

export type EditVaultMcpInput = Omit<AddVaultMcpInput, 'agentIds' | 'sharedWithAll' | 'query'>

type McpServerOf = VaultItemSummary['mcpServers'][number]

const referencedVariables = (server: Pick<McpServerOf, 'headers' | 'env' | 'url'>) => [...(server.url ? [server.url] : []), ...Object.values(server.headers), ...Object.values(server.env)].flatMap(mcpPlaceholderNames)

function freeVariable(base: string, taken: Set<string>): string {
    if (!taken.has(base)) return base
    for (let n = 2; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`
}

const sameRecord = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())

// The custom MCP server of an entry changed in place: its coworkers stay, and so does its server name,
// so their tools keep theirs. A value left empty keeps the one stored, a new one goes to a variable of
// its own until the change holds. A new address never gets the old sign-in's token, and a change the
// test turns away gives the entry back as it was, signed out if that token is gone.
export async function editVaultMcp(itemId: string, input: EditVaultMcpInput, actor?: Actor): Promise<{ item: VaultItemSummary; test: ConnectionTest | null }> {
    const ctx = await vaultContext(actor)
    const current = await getVaultItem(ctx.conn, itemId)
    await assertCanChangeItem(ctx.actor, current, ctx)
    const [server] = current.mcpServers
    if (current.kind !== 'mcp' || current.mcpServers.length !== 1) throw new Error('Only the server of a custom MCP entry is edited')
    const name = input.name.trim()
    if (!name) throw new Error('An MCP server needs a name')
    if (name.length > VAULT_ENTRY_NAME_MAX) throw new Error(`An entry name holds at most ${VAULT_ENTRY_NAME_MAX} characters`)
    const url = input.url?.trim()
    const command = input.command?.trim()
    if (!url === !command) throw new AccessDeniedError('vaultMcpTarget')
    if (url) refuseMaskedKey(name, (input.headers ?? []).map(pair => pair.value))

    const taken = new Set(current.envKeys)
    const written: Record<string, string> = {}
    const toRefs = (pairs: Array<{ name: string; value: string }> = [], stored: Record<string, string>) => {
        const refs: Record<string, string> = {}
        for (const pair of pairs) {
            const key = pair.name.trim()
            if (!key) continue
            if (!pair.value) {
                if (stored[key] !== undefined) refs[key] = stored[key]
                continue
            }
            const variable = freeVariable(entryVariable(server.name, key), taken)
            taken.add(variable)
            written[variable] = pair.value
            refs[key] = `\${${variable}}`
        }
        return refs
    }
    const headers = toRefs(input.headers, server.headers)
    const env = toRefs(input.env, server.env)
    const args = input.args ?? []
    const runsOn = url ? undefined : input.runsOn === undefined ? server.runsOn : (input.runsOn ?? undefined)
    const sameTarget = url ? url === server.url : command === server.command && JSON.stringify(args) === JSON.stringify(server.args) && runsOn === server.runsOn
    const transport = input.transport ?? (url === server.url ? server.transport : undefined)
    const next = { name: server.name, ...(url ? { url, ...(transport ? { transport } : {}), args: [] } : { command, args, ...(runsOn ? { runsOn } : {}) }), headers, env }

    if (sameTarget && sameRecord(headers, server.headers) && sameRecord(env, server.env)) return { item: await patchVaultItem(ctx.conn, itemId, { name }), test: null }

    const signInUrl = signInUrlOf(url, headers)
    const keepsToken = !!signInUrl && signInUrl === current.oauth?.url
    const signInFirst = signInUrl && !keepsToken ? await asksForSignIn(signInUrl) : false
    const dropsToken = !keepsToken && current.tokens.includes(server.name)
    if (dropsToken) await deleteVaultToken(ctx.conn, itemId, server.name)
    if (Object.keys(written).length > 0) await updateVaultItemEnv(ctx.conn, itemId, { set: written })
    const oauth = signInUrl ? (keepsToken ? current.oauth : { serverName: server.name, url: signInUrl }) : null
    const status = keepsToken ? current.status : signInFirst ? 'needs_auth' : 'active'
    // The entry as it was, its last verdict included: the patch to `active` cleared it. A token
    // already forgot leaves it signed out, lost from the moment the box recorded.
    const restore = async () => {
        await patchVaultItem(ctx.conn, itemId, { name: current.name, mcpServers: current.mcpServers, oauth: current.oauth ?? null, status: dropsToken ? 'needs_auth' : current.status })
        if (Object.keys(written).length > 0) await updateVaultItemEnv(ctx.conn, itemId, { remove: Object.keys(written) })
        if (current.health) {
            const { testedAt, passedAt, toolCount, problem, error, host, lostAt } = current.health
            await putVaultItemHealth(ctx.conn, itemId, { testedAt, passedAt, toolCount, problem, error: error ?? null, host, ...(dropsToken ? {} : { lostAt }) })
        }
    }
    const item = await rethrowConflict(ctx, () => patchVaultItem(ctx.conn, itemId, { name, mcpServers: [next], oauth, status })).catch(err => {
        bestEffort(restore(), 'vault: restore an MCP edit', { itemId })
        throw err
    })

    let edited = item
    const test =
        !url || signInFirst
            ? null
            : await testVaultEntry(ctx.conn, name, item, true, {
                  undo: restore,
                  ...(signInUrl && !keepsToken ? { waitForSignIn: async () => void (edited = await patchVaultItem(ctx.conn, itemId, { status: 'needs_auth' })) } : {}),
              })
    const stillUsed = new Set(referencedVariables({ url, headers, env }))
    const unused = referencedVariables(server).filter(variable => !stillUsed.has(variable))
    if (unused.length > 0) await updateVaultItemEnv(ctx.conn, itemId, { remove: unused })
    return { item: edited, test }
}
