// No 'server-only': the hourly check is a Trigger.dev task.
import { randomBytes } from 'node:crypto'
import { getDomain } from 'tldts'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/app/api/database.types'
import { publicDns, readDomain, verificationName, type DnsResolver, type DomainChallenge } from '@/ee/lib/organizations/domain-dns'
import { nextDomainState, sweepDomains, toDomainProblem, toDomainStatus, type DomainProblem, type DomainStatus, type DomainSweep } from '@/ee/lib/organizations/domain-state'
import { isPagesHostname, isReservedHostname, normalizeHostname } from '@/ee/lib/organizations/hostname'
import { forgetOrganizationBrands, organizationOfHost } from '@/ee/services/organization-brand.service'
import type { OrganizationContext } from '@/ee/services/organization-context.service'
import { pageDomainUnder, pageOfDomainHost, servedPageDomainHostnames } from '@/ee/services/page-domains.service'
import { readOrganizationEmailSending, type OrganizationEmailSending } from '@/ee/services/organization-email-domain.service'
import { canonicalHostname, classifyHost, edgeHostname, edgeHostnames, organizationDefaultHostname } from '@/lib/brand/host'
import { legacyRootDomains, organizationRootDomain } from '@/lib/brand/root-domain'
import { AppError } from '@/lib/i18n/action-error'
import { defaultPublishHost, publishHostname, sharedPublishHostnames } from '@/lib/published/host'
import { selectAll, selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>
type DomainInsert = Database['public']['Tables']['organization_domains']['Insert']
type DomainUpdate = Database['public']['Tables']['organization_domains']['Update']

const DOMAIN_COLUMNS = ['id', 'organization_id', 'hostname', 'kind', 'status', 'verification_token', 'problem', 'failing_since', 'verified_at', 'last_checked_at', 'created_at'] as const

type DomainRow = Pick<Database['public']['Tables']['organization_domains']['Row'], (typeof DOMAIN_COLUMNS)[number]>

const UNIQUE_VIOLATION = '23505'
export const MAX_DOMAINS = 10
// A click does not ask the DNS again this soon.
const CHECK_PACE_MS = 5_000
// A domain nobody finished setting up is no longer looked at on its own.
const PENDING_CHECKED_FOR_MS = 7 * 24 * 60 * 60 * 1000

export type DomainKind = 'app' | 'pages'
export type DomainRecord = { type: 'CNAME' | 'TXT'; name: string; value: string }
export type OrganizationDomain = { id: string; hostname: string; status: DomainStatus; problem: DomainProblem | null; records: DomainRecord[]; lastCheckedAt: string | null }
// `pages`: the domain the workspaces' published pages go under, one label below it, and
// `pagesDefaultHostname` the shared one they use until then (null where pages have no host).
export type OrganizationDomains = { defaultHostname: string | null; domains: OrganizationDomain[]; pages: OrganizationDomain | null; pagesDefaultHostname: string | null; email: OrganizationEmailSending }

const kindOf = (row: Pick<DomainRow, 'kind'>): DomainKind => (row.kind === 'pages' ? 'pages' : 'app')

// A pages domain points every name under it here: its check asks one of them.
const routedName = (row: Pick<DomainRow, 'hostname' | 'kind' | 'verification_token'>): string => (kindOf(row) === 'pages' ? `check-${row.verification_token.slice(-8)}.${row.hostname}` : row.hostname)

// A pages domain gets one wildcard certificate, through a DNS challenge it delegates to us: its
// `_acme-challenge` points at a name of ours, where the edge writes the answer. Never a certificate per
// page, which would spend the 50 a week Let's Encrypt gives a registered domain. `_acme` is no slug.
function challengeOf(row: Pick<DomainRow, 'hostname' | 'verification_token'>): DomainChallenge | null {
    const root = organizationRootDomain()
    if (!root) return null
    const key = row.verification_token.slice(-12)
    return { name: `_acme-challenge.${row.hostname}`, target: `${key}._acme.${root}`, formerTargets: legacyRootDomains().map(legacy => `${key}._acme.${legacy}`) }
}

function requireEdge(): string {
    const edge = edgeHostname()
    if (!edge) throw new AppError('domainsUnavailable')
    return edge
}

function recordsOf(row: DomainRow): DomainRecord[] {
    const edge = edgeHostname()
    if (!edge) return []
    const proof: DomainRecord = { type: 'TXT', name: verificationName(row.hostname), value: row.verification_token }
    const challenge = kindOf(row) === 'pages' && challengeOf(row)
    if (!challenge) return [{ type: 'CNAME', name: row.hostname, value: edge }, proof]
    return [{ type: 'CNAME', name: `*.${row.hostname}`, value: edge }, { type: 'CNAME', name: challenge.name, value: challenge.target }, proof]
}

function viewOf(row: DomainRow): OrganizationDomain {
    return {
        id: row.id,
        hostname: row.hostname,
        status: toDomainStatus(row.status),
        problem: toDomainProblem(row.problem),
        records: recordsOf(row),
        lastCheckedAt: row.last_checked_at,
    }
}

export async function listOrganizationDomains(ctx: OrganizationContext): Promise<OrganizationDomains> {
    const [{ data, error }, email] = await Promise.all([
        selectAll(ctx.supabase, 'organization_domains', DOMAIN_COLUMNS, { organization_id: ctx.organization.id }, { column: 'created_at', ascending: true }),
        readOrganizationEmailSending(ctx),
    ])
    if (error) throw new Error(error.message)
    const pages = data.find(row => kindOf(row) === 'pages')
    const pagesDefault = publishHostname() && defaultPublishHost(true)
    return {
        defaultHostname: organizationDefaultHostname(ctx.organization.slug),
        domains: data.filter(row => kindOf(row) === 'app').map(viewOf),
        pages: pages ? viewOf(pages) : null,
        pagesDefaultHostname: pagesDefault ? pagesDefault.split(':')[0] : null,
        email,
    }
}

export async function addOrganizationDomain({ supabase, organization }: OrganizationContext, rawHostname: string, kind: DomainKind = 'app'): Promise<void> {
    requireEdge()
    const hostname = normalizeHostname(rawHostname)
    if (!hostname) throw new AppError('domainInvalid')
    if (isReservedHostname(hostname, [organizationRootDomain(), ...legacyRootDomains(), ...sharedPublishHostnames(), canonicalHostname()])) throw new AppError('domainReserved')
    if (kind === 'pages' && !isPagesHostname(hostname)) throw new AppError('pagesDomainInvalid')

    const { data: served, error: servedError } = await selectMaybeSingle(supabase, 'organization_domains', ['organization_id'] as const, { hostname, status: 'active' })
    if (servedError) throw new Error(servedError.message)
    if (served && served.organization_id !== organization.id) throw new AppError('domainTaken')
    if (await pageOfDomainHost(hostname)) throw new AppError('domainTaken')

    // A page may set cookies on its parent domain: never on the one the app of the organization runs on.
    const registered = getDomain(hostname)
    const { data: others, error: othersError } = await selectMany(supabase, 'organization_domains', ['hostname'] as const, { organization_id: organization.id, kind: kind === 'pages' ? 'app' : 'pages' })
    if (othersError) throw new Error(othersError.message)
    if (registered && others?.some(other => getDomain(other.hostname) === registered)) throw new AppError('pagesDomainSharesApp', { domain: registered })
    // Nor on the one a workspace's page is served on: whoever owns it put a page there first.
    if (kind === 'app' && registered && (await pageDomainUnder(supabase, registered))) throw new AppError('pagesDomainSharesApp', { domain: registered })

    const max = kind === 'pages' ? 1 : MAX_DOMAINS
    const { data: count, error: countError } = await selectCount(supabase, 'organization_domains', { organization_id: organization.id, kind })
    if (countError) throw new Error(countError.message)
    if ((count ?? 0) >= max) throw new AppError('domainLimit', { max })

    const { error } = await supabase
        .from('organization_domains')
        .insert<DomainInsert>({ organization_id: organization.id, hostname, kind, status: 'pending', verification_token: `verify-${randomBytes(20).toString('hex')}` })
    if (error?.code === UNIQUE_VIOLATION) throw new AppError('domainAlreadyAdded')
    if (error) throw new Error(error.message)
}

// Another organization's domain answers like one that does not exist.
async function requireDomain({ supabase, organization }: OrganizationContext, domainId: string): Promise<DomainRow> {
    const { data, error } = await selectMaybeSingle(supabase, 'organization_domains', DOMAIN_COLUMNS, { id: domainId, organization_id: organization.id })
    if (error) throw new Error(error.message)
    if (!data) throw new AppError('domainNotFound')
    return data
}

export async function removeOrganizationDomain(ctx: OrganizationContext, domainId: string): Promise<void> {
    await requireDomain(ctx, domainId)
    const { error } = await ctx.supabase.from('organization_domains').delete().eq('id', domainId).eq('organization_id', ctx.organization.id)
    if (error) throw new Error(error.message)
    forgetOrganizationBrands()
}

export async function checkOrganizationDomain(ctx: OrganizationContext, domainId: string, dns: DnsResolver = publicDns()): Promise<void> {
    const row = await requireDomain(ctx, domainId)
    if (row.last_checked_at && Date.now() - Date.parse(row.last_checked_at) < CHECK_PACE_MS) return
    await checkDomain(ctx.supabase, row, dns)
}

// Written only over the state that was read: of two checks at once, the later one decides nothing on
// what the first just changed. `error` from the unique index of the active ones: another organization
// proved it first.
async function checkDomain(supabase: Client, row: DomainRow, dns: DnsResolver): Promise<DomainStatus> {
    const now = new Date()
    const status = toDomainStatus(row.status)
    requireEdge()
    const challenge = kindOf(row) === 'pages' ? challengeOf(row) : null
    const reading = await readDomain(dns, { hostname: row.hostname, routed: routedName(row), token: row.verification_token, edges: edgeHostnames(), ...(challenge ? { challenge } : {}) })
    const next = nextDomainState({ status, failing_since: row.failing_since }, reading, now)
    const activated = next.status === 'active' && status !== 'active'

    const write = (update: DomainUpdate) => supabase.from('organization_domains').update<DomainUpdate>({ ...update, last_checked_at: now.toISOString() }).eq('id', row.id).eq('status', row.status)
    const taken = async (): Promise<DomainStatus> => {
        const { error } = await write({ problem: 'taken' })
        if (error) throw new Error(error.message)
        return status
    }
    // An app proven while a workspace was proving a page under the same domain: the first one live keeps it.
    const registered = getDomain(row.hostname)
    if (activated && kindOf(row) === 'app' && registered && (await pageDomainUnder(supabase, registered))) return taken()
    const { error } = await write({ ...next, ...(activated ? { verified_at: now.toISOString() } : {}) })
    if (error?.code === UNIQUE_VIOLATION) return taken()
    if (error) throw new Error(error.message)
    if (next.status !== status) forgetOrganizationBrands()
    return next.status
}

// Every domain being served, and the recent ones still waiting for their records.
export async function checkOrganizationDomains(supabase: Client, dns: DnsResolver = publicDns()): Promise<DomainSweep> {
    const [served, waiting] = await Promise.all([
        selectAll(supabase, 'organization_domains', DOMAIN_COLUMNS, { status: 'active' }, { column: 'created_at', ascending: true }),
        selectAll(supabase, 'organization_domains', DOMAIN_COLUMNS, { status: ['pending', 'error'], created_at: { gte: new Date(Date.now() - PENDING_CHECKED_FOR_MS).toISOString() } }, { column: 'created_at', ascending: true }),
    ])
    const error = served.error ?? waiting.error
    if (error) throw new Error(error.message)
    return sweepDomains([...(served.data ?? []), ...(waiting.data ?? [])], row => checkDomain(supabase, row, dns))
}

// The domains Traefik hands to the edge, the same ones `isServedHostname` says yes to. A pages domain
// is handed as `*.<domain> <challenge target>`: the edge gets its wildcard certificate through the
// challenge the domain delegated, and every page has a name of its own under it.
export async function servedDomainHostnames(supabase: Client): Promise<string[]> {
    const [{ data, error }, pages] = await Promise.all([
        selectAll(supabase, 'organization_domains', ['hostname', 'kind', 'verification_token'] as const, { status: 'active' }, { column: 'hostname', ascending: true }),
        servedPageDomainHostnames(supabase),
    ])
    if (error) throw new Error(error.message)
    const organizations = data.flatMap(row => {
        if (kindOf(row) !== 'pages') return [row.hostname]
        const challenge = challengeOf(row)
        return challenge ? [`*.${row.hostname} ${challenge.target}`] : []
    })
    return [...organizations, ...pages]
}

// The names the edge may get a certificate for on demand: the default address of every organization,
// the app domains they proved, and the domains of a workspace's pages. A page under a pages domain is covered by its wildcard, never asked
// here. A suspended organization keeps its certificate, for the page that says so.
export async function isServedHostname(hostname: string): Promise<boolean> {
    if (normalizeHostname(hostname) !== hostname) return false
    const address = classifyHost(hostname)
    if (address.kind === 'legacy') return (await organizationOfHost({ kind: 'organization', slug: address.slug })) !== null
    if (address.kind !== 'organization' && address.kind !== 'domain') return false
    if (address.kind === 'domain' && (await pageOfDomainHost(address.hostname))) return true
    return (await organizationOfHost(address)) !== null
}
