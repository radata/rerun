// No 'server-only': the hourly check is a Trigger.dev task.
import { randomBytes } from 'node:crypto'
import { getDomain } from 'tldts'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/app/api/database.types'
import { publicDns, readDomain, verificationName, type DnsResolver } from '@/ee/lib/organizations/domain-dns'
import { nextDomainState, sweepDomains, toDomainProblem, toDomainStatus, type DomainStatus, type DomainSweep } from '@/ee/lib/organizations/domain-state'
import { isReservedHostname, normalizeHostname } from '@/ee/lib/organizations/hostname'
import { keeper } from '@/ee/lib/organizations/keeper'
import { canonicalHostname, edgeHostname, edgeHostnames } from '@/lib/brand/host'
import { legacyRootDomains, organizationRootDomain } from '@/lib/brand/root-domain'
import { AppError } from '@/lib/i18n/action-error'
import { sharedPublishHostnames } from '@/lib/published/host'
import type { PageDomain, WorkspaceDomain } from '@/lib/published/page-domain'
import { fileNameOf } from '@/lib/published/viewer-kind'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll, selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>
type DomainInsert = Database['public']['Tables']['published_domains']['Insert']
type DomainUpdate = Database['public']['Tables']['published_domains']['Update']

const DOMAIN_COLUMNS = ['id', 'workspace_id', 'published_file_id', 'hostname', 'status', 'verification_token', 'problem', 'failing_since', 'last_checked_at', 'created_at'] as const

type DomainRow = Pick<Database['public']['Tables']['published_domains']['Row'], (typeof DOMAIN_COLUMNS)[number]>
type PageRow = { id: string; slug: string; title: string | null; source_path: string; agent_id: string }

const UNIQUE_VIOLATION = '23505'
export const MAX_PAGE_DOMAINS = 10
// A click does not ask the DNS again this soon.
const CHECK_PACE_MS = 5_000
// A domain nobody finished setting up is no longer looked at on its own.
const PENDING_CHECKED_FOR_MS = 7 * 24 * 60 * 60 * 1000

function requireEdge(): string {
    const edge = edgeHostname()
    if (!edge) throw new AppError('domainsUnavailable')
    return edge
}

function recordsOf(row: DomainRow): PageDomain['records'] {
    const edge = edgeHostname()
    if (!edge) return []
    return [
        { type: 'CNAME', name: row.hostname, value: edge },
        { type: 'TXT', name: verificationName(row.hostname), value: row.verification_token },
    ]
}

// A served domain that stopped pointing here is `lost` already: its page went back to its usual
// address, and the domain only answers for a day more.
function domainOf(row: DomainRow): PageDomain {
    const status = toDomainStatus(row.status)
    const lost = status === 'error' || (status === 'active' && row.failing_since !== null)
    return { hostname: row.hostname, status: lost ? 'lost' : status, problem: toDomainProblem(row.problem), records: recordsOf(row), lastCheckedAt: row.last_checked_at }
}

async function pagesOf(supabase: Client, ids: string[]): Promise<Map<string, PageRow>> {
    if (ids.length === 0) return new Map()
    const { data, error } = await selectMany(supabase, 'published_files', ['id', 'slug', 'title', 'source_path', 'agent_id'] as const, { id: ids })
    if (error) throw new Error(error.message)
    return new Map((data ?? []).map(page => [page.id, page]))
}

// `defaultHostname`: where the page opens without its domain, given by the caller, who knows the
// workspace's publish host. `reach`: the coworkers whose pages the person sees, like the list of the
// published links: a domain of another one's page is left out, one without a page only shows its name.
export async function listPageDomains(supabase: Client, workspaceId: number, defaultHostname: (slug: string) => string | null, reach: 'all' | Set<string> = 'all'): Promise<WorkspaceDomain[]> {
    const { data, error } = await selectAll(supabase, 'published_domains', DOMAIN_COLUMNS, { workspace_id: workspaceId }, { column: 'created_at', ascending: true })
    if (error) throw new Error(error.message)
    const pages = await pagesOf(supabase, data.flatMap(row => (row.published_file_id ? [row.published_file_id] : [])))
    return data.flatMap(row => {
        const page = row.published_file_id ? pages.get(row.published_file_id) : undefined
        if (page && reach !== 'all' && !reach.has(page.agent_id)) return []
        return [{ id: row.id, domain: domainOf(row), page: page ? { slug: page.slug, title: page.title ?? fileNameOf(page.source_path), defaultHostname: defaultHostname(page.slug) } : null }]
    })
}

async function requirePage(supabase: Client, workspaceId: number, slug: string): Promise<string> {
    const { data, error } = await selectMaybeSingle(supabase, 'published_files', ['id'] as const, { workspace_id: workspaceId, slug })
    if (error) throw new Error(error.message)
    if (!data) throw new AppError('publishedSlugNotFound', { slug })
    return data.id
}

async function requireFreePage(supabase: Client, workspaceId: number, slug: string, except?: string): Promise<string> {
    const fileId = await requirePage(supabase, workspaceId, slug)
    const { data, error } = await selectMaybeSingle(supabase, 'published_domains', ['id'] as const, { published_file_id: fileId })
    if (error) throw new Error(error.message)
    if (data && data.id !== except) throw new AppError('pageHasDomain')
    return fileId
}

// A page may set cookies on its parent domain: never on the one an organization's app runs on, and a
// name is never ours. A domain already served for someone else is theirs until they let it go.
async function refuseHostname(supabase: Client, workspaceId: number, hostname: string): Promise<void> {
    if (isReservedHostname(hostname, [organizationRootDomain(), ...legacyRootDomains(), ...sharedPublishHostnames(), canonicalHostname()])) throw new AppError('domainReserved')
    const registered = getDomain(hostname)
    if (!registered || registered === hostname) throw new AppError('domainApex', { domain: hostname })

    const [page, organization, sharesApp] = await Promise.all([
        selectMaybeSingle(supabase, 'published_domains', ['workspace_id'] as const, { hostname, status: 'active' }),
        selectMaybeSingle(supabase, 'organization_domains', ['id'] as const, { hostname, status: 'active' }),
        appDomainUnder(supabase, registered),
    ])
    const error = page.error ?? organization.error
    if (error) throw new Error(error.message)
    if ((page.data && page.data.workspace_id !== workspaceId) || organization.data) throw new AppError('domainTaken')
    if (sharesApp) throw new AppError('pagesDomainSharesApp', { domain: registered })
}

// Whether an organization serves its app under `registered`. Asked when a domain is added, and again
// when it goes live: the other one may have been proven in between.
async function appDomainUnder(supabase: Client, registered: string): Promise<boolean> {
    const { data, error } = await selectMany(supabase, 'organization_domains', ['hostname'] as const, { kind: 'app', status: 'active', hostname: { ilike: `%${registered}` } })
    if (error) throw new Error(error.message)
    return (data ?? []).some(app => getDomain(app.hostname) === registered)
}

// Whether a workspace serves a page under `registered`, for an organization's app domain.
export async function pageDomainUnder(supabase: Client, registered: string): Promise<boolean> {
    const { data, error } = await selectMany(supabase, 'published_domains', ['hostname'] as const, { status: 'active', hostname: { ilike: `%${registered}` } })
    if (error) throw new Error(error.message)
    return (data ?? []).some(page => getDomain(page.hostname) === registered)
}

export async function addPageDomain(supabase: Client, workspaceId: number, rawHostname: string, slug: string): Promise<void> {
    requireEdge()
    const hostname = normalizeHostname(rawHostname)
    if (!hostname) throw new AppError('domainInvalid')
    await refuseHostname(supabase, workspaceId, hostname)
    const fileId = await requireFreePage(supabase, workspaceId, slug)

    const { data: count, error: countError } = await selectCount(supabase, 'published_domains', { workspace_id: workspaceId })
    if (countError) throw new Error(countError.message)
    if ((count ?? 0) >= MAX_PAGE_DOMAINS) throw new AppError('domainLimit', { max: MAX_PAGE_DOMAINS })

    const { error } = await supabase
        .from('published_domains')
        .insert<DomainInsert>({ workspace_id: workspaceId, published_file_id: fileId, hostname, status: 'pending', verification_token: `verify-${randomBytes(20).toString('hex')}` })
    if (error?.code === UNIQUE_VIOLATION) throw new AppError('domainAlreadyAdded')
    if (error) throw new Error(error.message)
}

// Another workspace's domain answers like one that does not exist.
async function requireDomain(supabase: Client, workspaceId: number, domainId: string): Promise<DomainRow> {
    const { data, error } = await selectMaybeSingle(supabase, 'published_domains', DOMAIN_COLUMNS, { id: domainId, workspace_id: workspaceId })
    if (error) throw new Error(error.message)
    if (!data) throw new AppError('domainNotFound')
    return data
}

export async function removePageDomain(supabase: Client, workspaceId: number, domainId: string): Promise<void> {
    await requireDomain(supabase, workspaceId, domainId)
    const { error } = await supabase.from('published_domains').delete().eq('id', domainId).eq('workspace_id', workspaceId)
    if (error) throw new Error(error.message)
    forgetPageDomains()
}

export async function setPageDomainPage(supabase: Client, workspaceId: number, domainId: string, slug: string): Promise<void> {
    await requireDomain(supabase, workspaceId, domainId)
    const fileId = await requireFreePage(supabase, workspaceId, slug, domainId)
    const { error } = await supabase.from('published_domains').update<DomainUpdate>({ published_file_id: fileId }).eq('id', domainId).eq('workspace_id', workspaceId)
    if (error?.code === UNIQUE_VIOLATION) throw new AppError('pageHasDomain')
    if (error) throw new Error(error.message)
    forgetPageDomains()
}

export async function checkPageDomain(supabase: Client, workspaceId: number, domainId: string, dns: DnsResolver = publicDns()): Promise<void> {
    const row = await requireDomain(supabase, workspaceId, domainId)
    if (row.last_checked_at && Date.now() - Date.parse(row.last_checked_at) < CHECK_PACE_MS) return
    await checkDomain(supabase, row, dns)
}

// Written only over the state that was read, like an organization's domain (checkDomain of
// organization-domains.service.ts).
async function checkDomain(supabase: Client, row: DomainRow, dns: DnsResolver): Promise<DomainStatus> {
    const now = new Date()
    const status = toDomainStatus(row.status)
    requireEdge()
    const reading = await readDomain(dns, { hostname: row.hostname, token: row.verification_token, edges: edgeHostnames() })
    const next = nextDomainState({ status, failing_since: row.failing_since }, reading, now)
    const activated = next.status === 'active' && status !== 'active'

    const write = (update: DomainUpdate) => supabase.from('published_domains').update<DomainUpdate>({ ...update, last_checked_at: now.toISOString() }).eq('id', row.id).eq('status', row.status)
    const taken = async (): Promise<DomainStatus> => {
        const { error } = await write({ problem: 'taken' })
        if (error) throw new Error(error.message)
        return status
    }
    // Proven while an organization was proving its app under the same domain: the first one live keeps it.
    const registered = getDomain(row.hostname)
    if (activated && registered && (await appDomainUnder(supabase, registered))) return taken()
    const { error } = await write({ ...next, ...(activated ? { verified_at: now.toISOString() } : {}) })
    if (error?.code === UNIQUE_VIOLATION) return taken()
    if (error) throw new Error(error.message)
    if (next.status !== status || next.failing_since !== row.failing_since) forgetPageDomains()
    return next.status
}

// Every domain being served, and the recent ones still waiting for their records.
export async function checkPageDomains(supabase: Client, dns: DnsResolver = publicDns()): Promise<DomainSweep> {
    const [served, waiting] = await Promise.all([
        selectAll(supabase, 'published_domains', DOMAIN_COLUMNS, { status: 'active' }, { column: 'created_at', ascending: true }),
        selectAll(supabase, 'published_domains', DOMAIN_COLUMNS, { status: ['pending', 'error'], created_at: { gte: new Date(Date.now() - PENDING_CHECKED_FOR_MS).toISOString() } }, { column: 'created_at', ascending: true }),
    ])
    const error = served.error ?? waiting.error
    if (error) throw new Error(error.message)
    return sweepDomains([...(served.data ?? []), ...(waiting.data ?? [])], row => checkDomain(supabase, row, dns))
}

// What the edge gets a certificate for: a page domain stays served while it is active and opens a
// page, failing for less than a day included, so that the certificate outlives a record being moved.
export async function servedPageDomainHostnames(supabase: Client): Promise<string[]> {
    const { data, error } = await selectAll(supabase, 'published_domains', ['hostname'] as const, { status: 'active', published_file_id: { notNull: true } }, { column: 'hostname', ascending: true })
    if (error) throw new Error(error.message)
    return data.map(row => row.hostname)
}

const pagesOfHosts = keeper(readPageOfHost)
const hostsOfWorkspaces = keeper(readHostsOfWorkspace)

export function forgetPageDomains(): void {
    pagesOfHosts.forget()
    hostsOfWorkspaces.forget()
}

// The page a domain opens: its slug while the domain is served, failing for less than a day included,
// since the visitor who still reaches it is shown the page rather than an error.
export async function pageOfDomainHost(hostname: string): Promise<{ slug: string; workspaceId: number } | null> {
    return pagesOfHosts.get(hostname)
}

async function readPageOfHost(hostname: string): Promise<{ slug: string; workspaceId: number } | null> {
    const supabase = createServiceRoleClient()
    const { data, error } = await selectMaybeSingle(supabase, 'published_domains', ['published_file_id', 'workspace_id'] as const, { hostname, status: 'active', published_file_id: { notNull: true } })
    if (error) throw new Error(`Could not read the page of ${hostname}: ${error.message}`)
    if (!data?.published_file_id) return null
    const page = (await pagesOf(supabase, [data.published_file_id])).get(data.published_file_id)
    return page ? { slug: page.slug, workspaceId: data.workspace_id } : null
}

// The domain each page of a workspace opens on, by slug: the ones pointing here only. One that stopped
// gets no new link, its page goes back to its shared address at once.
export async function pageHostsOfWorkspace(workspaceId: number): Promise<Map<string, string>> {
    return hostsOfWorkspaces.get(workspaceId)
}

async function readHostsOfWorkspace(workspaceId: number): Promise<Map<string, string>> {
    const supabase = createServiceRoleClient()
    const { data, error } = await selectMany(supabase, 'published_domains', ['hostname', 'published_file_id'] as const, { workspace_id: workspaceId, status: 'active', failing_since: { isNull: true }, published_file_id: { notNull: true } })
    if (error) throw new Error(`Could not read the page domains of workspace ${workspaceId}: ${error.message}`)
    const pages = await pagesOf(supabase, (data ?? []).flatMap(row => (row.published_file_id ? [row.published_file_id] : [])))
    return new Map((data ?? []).flatMap(row => {
        const page = row.published_file_id ? pages.get(row.published_file_id) : undefined
        return page ? [[page.slug, row.hostname] as const] : []
    }))
}
