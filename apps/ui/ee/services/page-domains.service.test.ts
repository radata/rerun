import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DnsResolver } from '@/ee/lib/organizations/domain-dns'
import { FAILING_FOR_MS } from '@/ee/lib/organizations/domain-state'
import { memoryDatabase } from '@/ee/test/memory-database'
import { withServiceRole } from '@/test/service-role'

vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/lib/app-url', () => ({ APP_URL: 'https://app.rerun.build' }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))

const { addPageDomain, checkPageDomain, checkPageDomains, forgetPageDomains, listPageDomains, MAX_PAGE_DOMAINS, pageHostsOfWorkspace, pageOfDomainHost, removePageDomain, servedPageDomainHostnames, setPageDomainPage } = await import('./page-domains.service')

const EDGE = 'edge.teamhq.cloud'
const HOST = 'portal.acme.com'
const OURS = 7
const THEIRS = 8

let world: ReturnType<typeof memoryDatabase>
let zone: Record<string, { cname?: string[]; txt?: string[] }>

const dns: DnsResolver = { cname: async name => zone[name]?.cname ?? [], a: async () => [], txt: async name => zone[name]?.txt ?? [] }
const domains = () => world.rows('published_domains')
const row = (hostname = HOST, workspaceId = OURS) => domains().find(domain => domain.hostname === hostname && domain.workspace_id === workspaceId) as Record<string, string | null>
const point = (name = HOST) => (zone[name] = { ...zone[name], cname: [EDGE] })
const prove = (name = HOST, workspaceId = OURS) => (zone[`_verify.${name}`] = { txt: [row(name, workspaceId).verification_token as string] })
const check = async (name = HOST, workspaceId = OURS) => {
    row(name, workspaceId).last_checked_at = '2026-01-01T00:00:00Z'
    await checkPageDomain(world.client, workspaceId, row(name, workspaceId).id as string, dns)
}
const page = (id: string, slug: string, workspaceId = OURS, title: string | null = null, agentId = 'agent-sales') => ({ id, slug, workspace_id: workspaceId, title, source_path: `pages/${slug}/index.html`, agent_id: agentId })

beforeEach(() => {
    vi.stubEnv('ORGANIZATION_ROOT_DOMAIN', 'teamhq.cloud')
    vi.stubEnv('PUBLISH_HOST', 'rerun.site')
    vi.stubEnv('ORGANIZATION_EDGE_IPS', '')
    zone = {}
    world = memoryDatabase(
        {
            published_files: [page('file-portal', 'portal-k3m9', OURS, 'Member portal'), page('file-report', 'report-x1y2', OURS, null, 'agent-ops'), page('file-rival', 'rival-a1b2', THEIRS)],
            published_domains: [],
            organization_domains: [],
        },
        { unique: { published_domains: [['workspace_id', 'hostname'], ['published_file_id']] }, defaults: { published_domains: () => ({ problem: null, failing_since: null, last_checked_at: null, created_at: new Date().toISOString() }) } }
    )
    withServiceRole(world)
    forgetPageDomains()
    return () => vi.unstubAllEnvs()
})

describe('adding a domain to a page', () => {
    it('lists it waiting, with the records to publish and the page it opens', async () => {
        await addPageDomain(world.client, OURS, ' Portal.Acme.com. ', 'portal-k3m9')
        expect(await listPageDomains(world.client, OURS, slug => `${slug}.rerun.site`)).toEqual([
            {
                id: expect.any(String),
                domain: {
                    hostname: HOST,
                    status: 'pending',
                    problem: null,
                    lastCheckedAt: null,
                    records: [
                        { type: 'CNAME', name: HOST, value: EDGE },
                        { type: 'TXT', name: `_verify.${HOST}`, value: expect.stringMatching(/^verify-[0-9a-f]{40}$/) },
                    ],
                },
                page: { slug: 'portal-k3m9', title: 'Member portal', defaultHostname: 'portal-k3m9.rerun.site' },
            },
        ])
        expect(await listPageDomains(world.client, THEIRS, () => null)).toEqual([])
    })

    it.each(['', 'acme', 'https://portal.acme.com/x', '10.0.0.1'])('refuses %j, which is not a name', async raw => {
        await expect(addPageDomain(world.client, OURS, raw, 'portal-k3m9')).rejects.toMatchObject({ code: 'domainInvalid' })
    })

    it.each(['x.rerun.site', 'acme.teamhq.cloud', 'app.rerun.build', 'rerun.com'])('refuses %s, which is Rerun’s', async raw => {
        await expect(addPageDomain(world.client, OURS, raw, 'portal-k3m9')).rejects.toMatchObject({ code: 'domainReserved' })
    })

    it('refuses a registered domain itself: its CNAME would break its other records', async () => {
        await expect(addPageDomain(world.client, OURS, 'acme.co.uk', 'portal-k3m9')).rejects.toMatchObject({ code: 'domainApex' })
    })

    it('refuses a name under the domain an organization serves its app on', async () => {
        world.rows('organization_domains').push({ id: 'org-app', organization_id: 'org', hostname: 'app.acme.com', kind: 'app', status: 'active' })
        await expect(addPageDomain(world.client, OURS, HOST, 'portal-k3m9')).rejects.toMatchObject({ code: 'pagesDomainSharesApp', params: { domain: 'acme.com' } })
    })

    it('refuses a domain another workspace serves, and a page of another workspace', async () => {
        world.rows('published_domains').push({ id: 'theirs', workspace_id: THEIRS, published_file_id: 'file-rival', hostname: HOST, status: 'active', verification_token: 'verify-x' })
        await expect(addPageDomain(world.client, OURS, HOST, 'portal-k3m9')).rejects.toMatchObject({ code: 'domainTaken' })
        await expect(addPageDomain(world.client, OURS, 'other.acme.com', 'rival-a1b2')).rejects.toMatchObject({ code: 'publishedSlugNotFound' })
    })

    it('gives a page a single domain', async () => {
        await addPageDomain(world.client, OURS, HOST, 'portal-k3m9')
        await expect(addPageDomain(world.client, OURS, 'www.acme.com', 'portal-k3m9')).rejects.toMatchObject({ code: 'pageHasDomain' })
    })

    it(`stops at ${MAX_PAGE_DOMAINS} domains a workspace`, async () => {
        for (let index = 0; index < MAX_PAGE_DOMAINS; index++) world.rows('published_domains').push({ id: `d${index}`, workspace_id: OURS, published_file_id: null, hostname: `p${index}.acme.com`, status: 'pending', verification_token: 'verify-x' })
        await expect(addPageDomain(world.client, OURS, HOST, 'portal-k3m9')).rejects.toMatchObject({ code: 'domainLimit' })
    })
})

describe('checking a domain', () => {
    beforeEach(() => addPageDomain(world.client, OURS, HOST, 'portal-k3m9'))

    it('waits for both records, and keeps showing them while only the proof is missing', async () => {
        await check()
        expect(row()).toMatchObject({ status: 'pending', problem: 'noRecord' })
        point()
        await check()
        const [listed] = await listPageDomains(world.client, OURS, () => null)
        expect(listed.domain).toMatchObject({ status: 'pending', problem: 'noToken', records: [expect.objectContaining({ type: 'CNAME' }), expect.objectContaining({ type: 'TXT' })] })
        prove()
        await check()
        expect(row()).toMatchObject({ status: 'active', problem: null })
    })

    it('opens its page on it once served, and the page opens there only', async () => {
        point()
        prove()
        await check()
        expect(await pageOfDomainHost(HOST)).toEqual({ slug: 'portal-k3m9', workspaceId: OURS })
        expect(await pageHostsOfWorkspace(OURS)).toEqual(new Map([['portal-k3m9', HOST]]))
        expect(await servedPageDomainHostnames(world.client)).toEqual([HOST])
    })

    it('does not go live under a domain an organization proved its app on meanwhile', async () => {
        world.rows('organization_domains').push({ id: 'org-app', organization_id: 'org', hostname: 'app.acme.com', kind: 'app', status: 'active' })
        point()
        prove()
        await check()
        expect(row()).toMatchObject({ status: 'pending', problem: 'taken' })
        expect(await pageOfDomainHost(HOST)).toBeNull()
    })

    it('sends the page back to its own address at once when the name stops pointing here, and lets the domain go after a day', async () => {
        point()
        prove()
        await check()
        zone[HOST] = {}
        await checkPageDomains(world.client, dns)
        expect(row()).toMatchObject({ status: 'active', problem: 'noRecord' })
        expect((await listPageDomains(world.client, OURS, () => null))[0].domain.status).toBe('lost')
        expect(await pageHostsOfWorkspace(OURS)).toEqual(new Map())
        expect(await pageOfDomainHost(HOST)).toEqual({ slug: 'portal-k3m9', workspaceId: OURS })

        row().failing_since = new Date(Date.now() - FAILING_FOR_MS - 1000).toISOString()
        const sweep = await checkPageDomains(world.client, dns)
        expect(sweep.lost).toEqual([HOST])
        expect(row()).toMatchObject({ status: 'error' })
        expect(await pageOfDomainHost(HOST)).toBeNull()
    })
})

describe('the page of a domain', () => {
    beforeEach(async () => {
        await addPageDomain(world.client, OURS, HOST, 'portal-k3m9')
        point()
        prove()
        await check()
    })

    it('changes to another page of the workspace', async () => {
        await setPageDomainPage(world.client, OURS, row().id as string, 'report-x1y2')
        expect(await pageOfDomainHost(HOST)).toEqual({ slug: 'report-x1y2', workspaceId: OURS })
        await expect(setPageDomainPage(world.client, OURS, row().id as string, 'rival-a1b2')).rejects.toMatchObject({ code: 'publishedSlugNotFound' })
    })

    it('stays set up without a page once that page is unpublished, and no longer serves', async () => {
        row().published_file_id = null
        forgetPageDomains()
        expect(await pageOfDomainHost(HOST)).toBeNull()
        expect(await servedPageDomainHostnames(world.client)).toEqual([])
        const [listed] = await listPageDomains(world.client, OURS, () => null)
        expect(listed.page).toBeNull()
    })

    it('is left out for a member who does not reach the coworker that published its page', async () => {
        world.rows('published_domains').push({ id: 'loose', workspace_id: OURS, published_file_id: null, hostname: 'loose.acme.com', status: 'pending', verification_token: 'verify-x' })
        expect((await listPageDomains(world.client, OURS, () => null, new Set(['agent-ops']))).map(entry => entry.domain.hostname)).toEqual(['loose.acme.com'])
        expect(await listPageDomains(world.client, OURS, () => null, new Set(['agent-sales']))).toHaveLength(2)
    })

    it('is disconnected by its own workspace only', async () => {
        await expect(removePageDomain(world.client, THEIRS, row().id as string)).rejects.toMatchObject({ code: 'domainNotFound' })
        await removePageDomain(world.client, OURS, row().id as string)
        expect(domains()).toEqual([])
        expect(await pageOfDomainHost(HOST)).toBeNull()
    })
})
