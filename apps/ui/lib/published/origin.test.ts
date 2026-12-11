import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ pageHosts: new Map<string, string>() }))
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/lib/app-url', () => ({ APP_URL: 'https://app.rerun.build' }))
vi.mock('@rerun/cloud/organizations.server', () => ({ pagesHostOfWorkspace: async () => null }))
vi.mock('@rerun/cloud/page-domains.server', () => ({ pageHostsOfWorkspace: async () => mocks.pageHosts, pageOfDomainHost: async () => null }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: async () => ({ organizationId: null }) }))

const { publishedOriginOf } = await import('./origin')
const { memberTicketUrl } = await import('./gate')

const SLUG = 'portal-k3m9xqw7pt'
const entry = { slug: SLUG, workspace_id: 7, access_version: 2 }

beforeEach(() => {
    vi.stubEnv('PUBLISH_HOST', 'rerun.site')
    vi.stubEnv('PUBLISHED_ACCESS_SECRET', 'test-secret')
    mocks.pageHosts = new Map()
})
afterEach(() => vi.unstubAllEnvs())

describe('where a page opens', () => {
    it('is under the host its workspace publishes on', async () => {
        expect(await publishedOriginOf(entry)).toBe(`https://${SLUG}.rerun.site`)
    })

    it('is the domain it has of its own, once served', async () => {
        mocks.pageHosts = new Map([[SLUG, 'portal.acme.com']])
        expect(await publishedOriginOf(entry)).toBe('https://portal.acme.com')
        expect(await publishedOriginOf({ ...entry, slug: 'report-x1y2z3w4v5' })).toBe('https://report-x1y2z3w4v5.rerun.site')
    })

    it('hands a member their ticket on that domain, where the cookie is then set', async () => {
        mocks.pageHosts = new Map([[SLUG, 'portal.acme.com']])
        const url = new URL((await memberTicketUrl(entry, 'user-1', { next: '/orders' }))!)
        expect(url.origin).toBe('https://portal.acme.com')
        expect(url.pathname).toBe('/__rerun/auth')
        expect(url.searchParams.get('next')).toBe('/orders')
    })
})
