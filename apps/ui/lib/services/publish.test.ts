import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { assertAgentInWorkspace, visibleAgentIds, workspaceActor } from '@/app/api/_auth/access'
import { AuthorizationError } from '@/app/api/_auth/errors'
import { fakeSupabase, type SupabaseCall } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'

import { publishFile, showPublished } from './publish'

vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
const pageDomains = vi.hoisted(() => ({ hosts: new Map<string, string>() }))
vi.mock('@rerun/cloud/page-domains.server', () => ({
    pageHostsOfWorkspace: async () => pageDomains.hosts,
    pageOfDomainHost: async (hostname: string) => (hostname === 'portal.acme.com' ? { slug: 'command-center-k3m9xqw7pt', workspaceId: 7 } : null),
}))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn(async () => ({ baseUrl: 'http://engine.test', apiKey: 'key' })) }))
vi.mock('@/lib/engine/client', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/engine/client')>()),
    listFiles: vi.fn(async () => []),
    fetchRawFile: vi.fn(async () => new Response('<title>Daily Brief</title>', { headers: { 'Content-Type': 'text/html' } })),
}))
vi.mock('@/lib/webhooks/hub-events', () => ({ emitCoworkerEvent: vi.fn() }))
vi.mock('@/app/api/_auth/access', async importOriginal => ({
    ...(await importOriginal<typeof import('@/app/api/_auth/access')>()),
    assertAgentInWorkspace: vi.fn(),
    visibleAgentIds: vi.fn(async () => 'all'),
}))

const SLUG = 'command-center-k3m9xqw7pt'
const row = (slug: string, title: string, contentType: string, agentId = 'agent-ops') => ({
    slug,
    agent_id: agentId,
    source_path: `sites/${slug}`,
    kind: contentType === 'text/html' ? 'site' : 'file',
    content_type: contentType,
    size: 10,
    title,
    access: 'workspace',
    requested_access: null,
    invited: [],
    password_hash: null,
    thumbnail_key: null,
    created_at: '2026-12-01',
    updated_at: '2026-12-01',
})
const ROWS = [row(SLUG, 'Command center', 'text/html'), row('q3-report-a1b2c3d4e5', 'Q3 report', 'application/pdf')]

function slugAsked(calls: readonly SupabaseCall[]): unknown {
    return calls.find(call => call.method === 'eq' && call.args[0] === 'slug')?.args[1]
}

// A coworker brings back a page already published, its own or another coworker's.
describe('showPublished', () => {
    const MEMBER = { kind: 'user', userId: 'user-1', workspaceId: 7, role: 'member', boxScope: 'all' } as const

    beforeEach(() => {
        vi.stubEnv('PUBLISH_HOST', 'rerun.site')
        withServiceRole(
            fakeSupabase((table, calls) => {
                if (table !== 'published_files') return undefined
                const slug = slugAsked(calls)
                return slug === undefined ? { data: ROWS } : { data: ROWS.find(listed => listed.slug === slug) ?? null }
            }),
        )
    })
    afterEach(() => vi.unstubAllEnvs())

    it('finds a page by its slug, its address, its address without https://, or its address on an agency’s pages domain', async () => {
        for (const asked of [SLUG, `https://${SLUG}.rerun.site/tasks`, `${SLUG}.rerun.site`, `https://${SLUG}.pages.acme-sites.com/`]) {
            await expect(showPublished(workspaceActor(7), asked)).resolves.toMatchObject({ status: 'shown', slug: SLUG, title: 'Command center' })
        }
    })

    it('finds a page by its address on a domain of its own, and gives that address back', async () => {
        pageDomains.hosts = new Map([[SLUG, 'portal.acme.com']])
        await expect(showPublished(workspaceActor(7), 'https://portal.acme.com/tasks')).resolves.toMatchObject({ slug: SLUG, url: 'https://portal.acme.com' })
        pageDomains.hosts = new Map()
    })

    it('names the pages of the workspace when the slug is unknown, never another file', async () => {
        const miss = showPublished(workspaceActor(7), 'command-centre')

        await expect(miss).rejects.toThrow(`"Command center" (${SLUG})`)
        await expect(miss).rejects.not.toThrow('Q3 report')
    })

    it('shows a member no page of a Box they do not reach', async () => {
        vi.mocked(assertAgentInWorkspace).mockRejectedValueOnce(new AuthorizationError())

        await expect(showPublished(MEMBER, SLUG)).rejects.toThrow(AuthorizationError)
        expect(assertAgentInWorkspace).toHaveBeenCalledWith('agent-ops', 'use', MEMBER)
    })

    it('lists only the pages the member reaches', async () => {
        vi.mocked(visibleAgentIds).mockResolvedValueOnce(new Set(['agent-sales']))

        await expect(showPublished(MEMBER, 'nothing-here')).rejects.toThrow('publish the page first')
    })
})

// A scheduled task and a chat of the same coworker republish one brief under names of their own (RER-940).
describe('publishFile', () => {
    const PATH = 'work/daily-brief.html'
    const AGREED = 'work-daily-brief-psd2ntqk2t'
    const published = { slug: AGREED, kind: 'file', storage_key: `7/${AGREED}/daily-brief.html`, files: null, thumbnail_key: null, data_tables: null, access: 'public', requested_access: null, invited: [], password_hash: null, access_version: 1 }

    function withPublished(existing: typeof published | null) {
        const db = fakeSupabase((table, calls) => {
            if (table === 'agents') return { data: { engine_agent_id: 'engine-agent', space_id: 'space-1', workspace_id: 7 } }
            if (table === 'published_files') return calls.some(call => call.method === 'eq' && call.args[0] === 'source_path') ? { data: existing } : { data: null }
            return undefined
        })
        const bucket = { upload: vi.fn(async () => ({ error: null })), remove: vi.fn(async () => ({ error: null })) }
        Object.assign(db.client, { storage: { createBucket: vi.fn(async () => ({ error: null })), from: () => bucket } })
        return withServiceRole(db)
    }

    beforeEach(() => vi.stubEnv('PUBLISH_HOST', 'rerun.site'))
    afterEach(() => vi.unstubAllEnvs())

    it('keeps the address of a republished path, whatever name the coworker passes this time', async () => {
        const db = withPublished(published)

        const messages: string[] = []
        for (const slug of ['daily-brief', 'work-daily-brief', AGREED, undefined]) {
            const result = await publishFile('agent-ops', PATH, slug)
            expect(result).toMatchObject({ slug: AGREED, url: `https://${AGREED}.rerun.site` })
            messages.push(result.message)
        }
        expect(db.writes('published_files').map(write => (write.payload as { slug: string }).slug)).toEqual([AGREED, AGREED, AGREED, AGREED])
        expect(messages.map(message => message.includes('kept its address'))).toEqual([true, true, false, false])
    })

    it('names a first publish after the slug it is given, with a random suffix', async () => {
        withPublished(null)

        const { slug, message } = await publishFile('agent-ops', PATH, 'daily-brief')

        expect(slug).toMatch(/^daily-brief-[a-z2-9]{10}$/)
        expect(message).not.toContain('kept its address')
    })
})
