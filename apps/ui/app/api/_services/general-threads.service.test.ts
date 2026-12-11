// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { adminActor, reached, session } from './conversation.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { assertAgentAccess } from '@/app/api/_auth/access'
import { resolveAgentTarget } from '@/app/api/_services/chat.service'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany } from '@/supabase/supabase-helpers'
import { THREAD_PAGE_SIZE } from '@rerun/contracts'
import { listAgentThreads } from './general-threads.service'

describe('listAgentThreads', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(assertAgentAccess).mockResolvedValue(reached())
        vi.mocked(createServiceRoleClient).mockReturnValue({} as never)
    })

    it('reads the newest threads of the coworker from Supabase alone, General left out', async () => {
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [{ ...session('a', 's2', '2026-11-08T10:00:00Z'), automation_name: 'Daily check', outcome: 'done', origin_agent_id: null, first_message: 'Check the funnel' }], error: null } as never)

        const { threads, before } = await listAgentThreads('a', adminActor)

        expect(assertAgentAccess).toHaveBeenCalledWith('a', 'use', adminActor)
        expect(vi.mocked(selectMany).mock.calls[0].slice(3)).toEqual([{ agent_id: 'agent-1', kind: 'thread', archived_at: { isNull: true }, created_at: undefined }, { column: 'created_at', ascending: false }, THREAD_PAGE_SIZE])
        expect(vi.mocked(resolveAgentTarget)).not.toHaveBeenCalled()
        expect(before).toBeNull()
        expect(threads).toEqual([{ id: 's2', title: 's2 title', status: 'idle', source: 'dashboard', createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z', originAgentId: null, automationName: 'Daily check', outcome: 'done', firstMessage: 'Check the funnel' }])
    })

    it('reads a page at a time: a full page names the next, which starts at its oldest thread', async () => {
        const full = Array.from({ length: THREAD_PAGE_SIZE }, (_, i) => session('a', `t${i}`, new Date(Date.UTC(2026, 10, 8, 12, 0, 0) - i * 60_000).toISOString()))
        vi.mocked(selectMany).mockResolvedValueOnce({ data: full, error: null } as never).mockResolvedValueOnce({ data: full.slice(0, 3), error: null } as never)

        const first = await listAgentThreads('a', adminActor)
        expect(first.threads).toHaveLength(THREAD_PAGE_SIZE)
        expect(first.before).toBe(full.at(-1)!.created_at)

        const next = await listAgentThreads('a', adminActor, first.before!)
        expect(vi.mocked(selectMany).mock.calls[1][3]).toMatchObject({ created_at: { lte: first.before } })
        expect(next.before).toBeNull()
    })

    it("reads only the caller's own threads of the Chief of Staff, and none for an API key", async () => {
        const foreman = { ...reached(), agent: { id: 'cos-1', workspace_id: 7, kind: 'foreman' as const, space_id: null, engine_agent_id: 'foreman' } }
        vi.mocked(assertAgentAccess).mockResolvedValueOnce(foreman).mockResolvedValueOnce({ ...foreman, actor: { kind: 'workspace', workspaceId: 7 } })
        vi.mocked(selectMany).mockReset().mockResolvedValue({ data: [], error: null } as never)

        await listAgentThreads('foreman', adminActor)
        expect(vi.mocked(selectMany).mock.calls[0][3]).toEqual({ agent_id: 'cos-1', kind: 'thread', archived_at: { isNull: true }, owner_user_id: adminActor.kind === 'user' ? adminActor.userId : '', created_at: undefined })

        vi.mocked(selectMany).mockClear()
        expect(await listAgentThreads('foreman', { kind: 'workspace', workspaceId: 7 })).toEqual({ threads: [], before: null })
        expect(selectMany).not.toHaveBeenCalled()
    })
})
