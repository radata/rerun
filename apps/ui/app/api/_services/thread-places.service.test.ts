import { beforeEach, describe, expect, it, vi } from 'vitest'

import { assertAgentAccess } from '@/app/api/_auth/access'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, tableResolver } from '@/test/supabase-fake'

import { listAgentThreadPlaces, ROUTINE_SCAN_LIMIT } from './thread-places.service'

vi.mock('@/app/api/_auth/access', () => ({ assertAgentAccess: vi.fn() }))
vi.mock('@/app/api/_services/session-history.service', () => ({ NOT_ARCHIVED: { archived_at: { isNull: true } }, ownerFilterOf: () => ({ filter: {} }) }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))

type Source = 'dashboard' | 'agent' | 'delegate' | 'schedule' | 'trigger'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString()

const session = (id: string, source: Source, minute: number, routine: { automation_name?: string | null; title?: string; outcome?: string } = {}) => ({
    id,
    agent_id: 'row-1',
    kind: 'thread',
    archived_at: null,
    source,
    updated_at: at(minute),
    title: routine.title ?? id,
    automation_name: routine.automation_name ?? null,
    outcome: routine.outcome ?? null,
})

const placesOf = async (sessions: ReturnType<typeof session>[]) => {
    vi.mocked(createServiceRoleClient).mockReturnValue(fakeSupabase(tableResolver({ sessions })).client as never)
    return listAgentThreadPlaces('agent-1')
}

describe('the places of a coworker’s threads', () => {
    beforeEach(() => {
        vi.mocked(assertAgentAccess).mockResolvedValue({ actor: { kind: 'user', userId: 'u-1' }, agent: { id: 'row-1', kind: 'coworker' } } as never)
    })

    it('counts a thread another coworker delegated among From coworkers, not among the chats', async () => {
        const places = await placesOf([session('c1', 'dashboard', 1), session('a1', 'agent', 2), session('d1', 'delegate', 3)])
        expect(places).toMatchObject({ chats: 1, fromCoworkers: 2 })
    })

    it('keeps a routine whose last run is older than a full page of another one, with every run counted', async () => {
        const webhook = Array.from({ length: ROUTINE_SCAN_LIMIT + 5 }, (_, index) => session(`w${index}`, 'trigger', 100 + index, { automation_name: 'Stripe payouts' }))
        const weekly = [session('r1', 'schedule', 1, { automation_name: 'Weekly leads', outcome: 'failed' }), session('r0', 'schedule', 0, { automation_name: 'Weekly leads' })]
        const legacy = session('l1', 'schedule', 2, { title: 'Daily digest' })
        const places = await placesOf([...webhook, ...weekly, legacy])
        expect(places.routines).toEqual([
            { name: 'Stripe payouts', byTitle: false, source: 'trigger', runs: ROUTINE_SCAN_LIMIT + 5, lastFailed: false },
            { name: 'Daily digest', byTitle: true, source: 'schedule', runs: 1, lastFailed: false },
            { name: 'Weekly leads', byTitle: false, source: 'schedule', runs: 2, lastFailed: true },
        ])
    })
})
