import { mobileApi, type RewindYear } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { callRoute, contractContext, expectContract } from '@/test/mobile-contract'
import { fakeSupabase, tableResolver, type FakeSupabase } from '@/test/supabase-fake'

// The yearly Rewind of the mobile app: the story, its card, its public page.
const year: RewindYear = {
    year: 2026,
    workspaceName: 'Northwind',
    startedOn: null,
    hoursWorked: 120,
    runs: 480,
    coworkers: [{ id: 'agent-scout', name: 'Scout', runs: 300, hours: 80, look: null }],
    hourly: Array.from({ length: 24 }, () => 20),
    busiestDay: { date: '2026-03-14', runs: 40 },
    longestRun: { title: 'Enrich the leads', coworker: 'Scout', minutes: 92 },
    apps: [{ slug: 'gmail', name: 'Gmail', logo: '/services/gmail.svg', calls: 900 }],
    pagesRead: 1200,
    wordsWritten: 90_000,
    filesWritten: 30,
    memory: { content: 'Our ICP is B2B SaaS', recalls: 12, coworker: 'Scout' },
    persona: 'researcher',
    topPercent: null,
}

const brand = { organizationId: null, name: 'Rerun', iconUrl: null, color: null, chiefOfStaffImageUrl: null }
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

const state = vi.hoisted(() => ({ db: null as FakeSupabase | null, ctx: null as WorkspaceContext | null, year: null as RewindYear | null, shared: null as string | null }))

vi.mock('@/app/api/_auth/ownership', async importOriginal => (await import('@/test/mobile-contract')).ownershipMock(state, importOriginal))
vi.mock('@/app/api/_services/rewind.service', async importOriginal => {
    const actual = await importOriginal<typeof import('@/app/api/_services/rewind.service')>()
    return {
        ...actual,
        readRewindView: async () => ({ year: state.year, shareUrl: state.shared, brand }),
        readPublicRewind: async () => state.year && actual.publicRewind(state.year),
        shareWorkspaceRewind: async () => {
            if (!state.year) throw new actual.RewindUnavailableError()
            state.shared = 'https://app.rerun.build/rewind/abc123'
            return state.shared
        },
        unshareWorkspaceRewind: async () => {
            state.shared = null
        },
    }
})
vi.mock('@/lib/rewind/card', () => ({
    rewindCardResponse: async () => new Response(png, { headers: { 'Content-Type': 'image/png', 'Content-Disposition': 'attachment; filename="rewind-2026.png"' } }),
}))

// The first call imports the routes cold, which takes a few seconds on a busy machine.
describe('the Rewind of the mobile app', { timeout: 30_000 }, () => {
    beforeEach(() => {
        state.db = fakeSupabase(tableResolver({}))
        state.ctx = contractContext(state.db)
        state.year = year
        state.shared = null
    })

    it('reads the year, not shared yet, and nothing outside its weeks', async () => {
        const { GET } = await import('@/app/api/v1/rewind/route')
        expect(await expectContract(mobileApi.getRewind, await callRoute(GET, mobileApi.getRewind))).toEqual({ year, shareUrl: null, brand })
        state.year = null
        expect(await expectContract(mobileApi.getRewind, await callRoute(GET, mobileApi.getRewind))).toEqual({ year: null, shareUrl: null, brand })
    })

    it('hands the card over as a picture, and refuses it without a Rewind', async () => {
        const { GET } = await import('@/app/api/v1/rewind/card/route')
        expect(await expectContract(mobileApi.getRewindCard, await callRoute(GET, mobileApi.getRewindCard, { query: { format: 'story' } }))).toEqual(png)
        state.year = null
        await expectContract(mobileApi.getRewindCard, await callRoute(GET, mobileApi.getRewindCard, { query: { format: 'story' } }), 404)
    })

    it('makes the Rewind public, then takes it down', async () => {
        const { POST, DELETE } = await import('@/app/api/v1/rewind/share/route')
        expect(await expectContract(mobileApi.shareRewind, await callRoute(POST, mobileApi.shareRewind))).toEqual({ shareUrl: 'https://app.rerun.build/rewind/abc123' })
        expect(await expectContract(mobileApi.unshareRewind, await callRoute(DELETE, mobileApi.unshareRewind))).toBeUndefined()
        expect(state.shared).toBeNull()
        state.year = null
        await expectContract(mobileApi.shareRewind, await callRoute(POST, mobileApi.shareRewind), 404)
    })
})
