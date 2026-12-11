import { RERUN_BRAND } from '@rerun/contracts'
import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ updateSession: vi.fn(), organizationOfHost: vi.fn(), organizationOfPagesHost: vi.fn(), pagesHostOfWorkspace: vi.fn(), loadPublished: vi.fn(), whiteLabelWorkspaces: new Set<number>() }))
vi.mock('@/supabase/middleware', () => ({ updateSession: mocks.updateSession }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))
vi.mock('@rerun/cloud/organizations.server', () => ({ organizationOfHost: mocks.organizationOfHost, organizationOfPagesHost: mocks.organizationOfPagesHost, pagesHostOfWorkspace: mocks.pagesHostOfWorkspace }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: async (workspaceId: number) => ({ organizationId: mocks.whiteLabelWorkspaces.has(workspaceId) ? 'org-n' : null }) }))
vi.mock('@/lib/published/gate', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/published/gate')>()), loadPublished: mocks.loadPublished, frameAncestorsPolicy: async () => null }))
vi.mock('@/lib/app-url', () => ({ APP_URL: 'https://app.rerun.build' }))

const { proxy } = await import('./proxy')

const NORDLYS = { brand: { ...RERUN_BRAND, organizationId: 'org-n', name: 'Nordlys' }, organizationId: 'org-n', suspended: false }
const HAVRE = { brand: { ...RERUN_BRAND, organizationId: 'org-h', name: 'Havre' }, organizationId: 'org-h', suspended: true }

const request = (host: string, path = '/', init: { method?: string; headers?: Record<string, string> } = {}) => new NextRequest(`https://${host}${path}`, { method: init.method, headers: { host, 'sec-fetch-dest': 'document', ...init.headers } })

beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('ORGANIZATION_ROOT_DOMAIN', 'rerun.work')
    vi.stubEnv('PUBLISH_HOST', 'rerun.site')
    mocks.updateSession.mockImplementation(async () => NextResponse.next())
    mocks.organizationOfPagesHost.mockResolvedValue(null)
    mocks.pagesHostOfWorkspace.mockResolvedValue(null)
    mocks.loadPublished.mockResolvedValue(null)
    mocks.whiteLabelWorkspaces.clear()
    mocks.organizationOfHost.mockImplementation(async (address: { slug?: string; hostname?: string }) => (address.slug === 'nordlys' || address.hostname === 'app.nordlys.no' ? NORDLYS : address.slug === 'havre' ? HAVRE : null))
})
afterEach(() => vi.unstubAllEnvs())

describe('a host that is nobody’s', () => {
    it.each(['stranger.com', 'nobody.rerun.work', 'rerun.work', 'x.y.rerun.work'])('%s answers 404 and never reads a session', async host => {
        const response = await proxy(request(host, '/auth'))
        expect(response.status).toBe(404)
        expect(mocks.updateSession).not.toHaveBeenCalled()
    })

    it('is the forwarded one only under a name no visitor types', async () => {
        expect((await proxy(request('app.rerun.build', '/', { headers: { 'x-forwarded-host': 'stranger.com' } }))).status).not.toBe(404)
        expect((await proxy(request('rerun-ui:3000', '/', { headers: { 'x-forwarded-host': 'stranger.com' } }))).status).toBe(404)
    })
})

describe('an organization’s address', () => {
    it.each(['nordlys.rerun.work', 'app.nordlys.no'])('%s hands its own site to the session, and is not framed by others', async host => {
        const response = await proxy(request(host, '/'))
        expect(mocks.updateSession).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'organization', organizationId: 'org-n' }))
        expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    })

    it.each(['/auth/callback', '/auth/desktop', '/i/abc', '/redeem', '/welcome', '/render/lab', '/api/oauth/mobile/start', '/api/webhooks/linkup'])('has no %s', async path => {
        expect((await proxy(request('nordlys.rerun.work', path))).status).toBe(404)
        expect(mocks.updateSession).not.toHaveBeenCalled()
    })

    it('takes the calls of the Slack coworkers of its clients', async () => {
        const response = await proxy(request('nordlys.rerun.work', '/api/webhooks/slack/conn-1', { method: 'POST' }))
        expect(response.status).not.toBe(404)
        expect(mocks.updateSession).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'organization' }))
    })

    it('says a page is a page, and only a page', async () => {
        await proxy(request('nordlys.rerun.work', '/', { headers: { 'x-rerun-page': 'forged' } }))
        expect((mocks.updateSession.mock.calls[0][0] as NextRequest).headers.get('x-rerun-page')).toBe('1')
        await proxy(request('nordlys.rerun.work', '/', { method: 'POST', headers: { 'x-rerun-page': 'forged' } }))
        expect((mocks.updateSession.mock.calls[1][0] as NextRequest).headers.get('x-rerun-page')).toBeNull()
        await proxy(request('nordlys.rerun.work', '/api/chat', { headers: { 'x-rerun-page': 'forged' } }))
        expect((mocks.updateSession.mock.calls[2][0] as NextRequest).headers.get('x-rerun-page')).toBeNull()
    })
})

describe('a suspended organization’s address', () => {
    it('shows its page and nothing else, sign-in included', async () => {
        for (const path of ['/', '/auth', '/organization']) {
            const response = await proxy(request('havre.rerun.work', path))
            expect(response.status).toBe(403)
            expect(response.headers.get('x-middleware-rewrite')).toContain('/host-unavailable')
        }
        expect((await proxy(request('havre.rerun.work', '/api/chat', { method: 'POST' }))).status).toBe(403)
        expect(mocks.updateSession).not.toHaveBeenCalled()
    })
})

describe('Rerun’s own address', () => {
    it.each(['app.rerun.build', 'staging.rerun.build', 'localhost:3050'])('%s is untouched: no frame rule, no lookup', async host => {
        const response = await proxy(request(host, '/'))
        expect(response.headers.get('content-security-policy')).toBeNull()
        expect(mocks.organizationOfHost).not.toHaveBeenCalled()
        expect(mocks.updateSession).toHaveBeenCalledWith(expect.anything(), { kind: 'rerun' })
    })

    it('marks no page where organizations have no address', async () => {
        vi.stubEnv('ORGANIZATION_ROOT_DOMAIN', '')
        await proxy(request('nordlys.rerun.work', '/', { headers: { 'x-rerun-page': 'forged' } }))
        expect((mocks.updateSession.mock.calls[0][0] as NextRequest).headers.get('x-rerun-page')).toBe('forged')
        expect(mocks.organizationOfHost).not.toHaveBeenCalled()
    })

    it('fails closed when the organization of a host cannot be read', async () => {
        mocks.organizationOfHost.mockRejectedValue(new Error('down'))
        await expect(proxy(request('nordlys.rerun.work', '/'))).rejects.toThrow('down')
    })
})

describe('the former root of the organizations', () => {
    beforeEach(() => {
        vi.stubEnv('ORGANIZATION_ROOT_DOMAIN', 'teamhq.cloud')
        vi.stubEnv('ORGANIZATION_LEGACY_ROOT_DOMAINS', 'rerun.work')
    })

    it('sends an organization’s former address on for good, path and query kept', async () => {
        const response = await proxy(request('nordlys.rerun.work', '/i/abc?next=%2Fchat'))
        expect(response.status).toBe(308)
        expect(response.headers.get('location')).toBe('https://nordlys.teamhq.cloud/i/abc?next=%2Fchat')
        expect(mocks.updateSession).not.toHaveBeenCalled()
    })

    it('knows no former address of an organization that does not exist', async () => {
        expect((await proxy(request('nobody.rerun.work', '/'))).status).toBe(404)
    })
})

describe('a published page asked off its own host', () => {
    const SLUG = 'q1-report-k3m9xqw7pt'
    const entry = (workspaceId: number) => ({ slug: SLUG, workspace_id: workspaceId, access: 'public', kind: 'site', content_type: 'text/html', files: [], access_version: 1 })

    beforeEach(() => vi.stubEnv('WHITE_LABEL_PUBLISH_HOST', 'sharedpage.space'))

    it('moves a white label page from Rerun’s host to the shared white label one', async () => {
        mocks.whiteLabelWorkspaces.add(7)
        mocks.loadPublished.mockResolvedValue(entry(7))
        const response = await proxy(request(`${SLUG}.rerun.site`, '/deck/2?x=1'))
        expect(response.status).toBe(308)
        expect(response.headers.get('location')).toBe(`https://${SLUG}.sharedpage.space/deck/2?x=1`)
    })

    it('moves it again to the agency’s pages domain once proven', async () => {
        mocks.whiteLabelWorkspaces.add(7)
        mocks.pagesHostOfWorkspace.mockResolvedValue('pages.acme.com')
        mocks.loadPublished.mockResolvedValue(entry(7))
        expect((await proxy(request(`${SLUG}.sharedpage.space`, '/'))).headers.get('location')).toBe(`https://${SLUG}.pages.acme.com/`)
    })

    it('does not exist on another agency’s pages domain', async () => {
        mocks.organizationOfPagesHost.mockResolvedValue({ organizationId: 'org-h', slug: SLUG })
        mocks.loadPublished.mockResolvedValue(entry(8))
        const response = await proxy(request(`${SLUG}.pages.havre.io`, '/'))
        expect(response.status).toBe(404)
        expect(response.headers.get('x-middleware-rewrite')).toContain('/published-gate/')
    })

    it('opens where it belongs', async () => {
        mocks.loadPublished.mockResolvedValue(entry(8))
        const response = await proxy(request(`${SLUG}.rerun.site`, '/'))
        expect(response.status).toBe(200)
        expect(response.headers.get('x-middleware-rewrite')).toContain(`/published-site/${SLUG}`)
    })
})
