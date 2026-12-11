// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { adminActor, history, historyCall, minutesAgo, reached, session } from './conversation.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { assertAgentAccess } from '@/app/api/_auth/access'
import { resolveAgentTarget } from '@/app/api/_services/chat.service'
import { listSessions } from '@/lib/engine/client'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany } from '@/supabase/supabase-helpers'
import { listAgentSessions, SESSION_HISTORY_LIMIT } from './session-history.service'

describe('listAgentSessions', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(assertAgentAccess).mockResolvedValue(reached())
        vi.mocked(createServiceRoleClient).mockReturnValue({} as never)
        vi.mocked(resolveAgentTarget).mockResolvedValue({ conn: {}, engineAgentId: 'engine-agent' } as never)
        vi.mocked(listSessions).mockResolvedValue([])
    })

    const fullPageOf = (source: string) => Array.from({ length: SESSION_HISTORY_LIMIT }, (_, i) => ({ ...session('a', `${source}-${i}`, minutesAgo(i)), source }))
    const engineSession = (id: string, updatedAt: string, originAgentId: string | null = 'engine-peer') => ({ id, title: `${id} title`, status: 'open', source: originAgentId ? 'agent' : 'dashboard', originAgentId, createdAt: updatedAt, updatedAt })

    it('reads the newest threads in order with a limit, and the General apart', async () => {
        history({ threads: [session('a', 't1', minutesAgo(5))], general: [{ ...session('a', 'g', minutesAgo(9000)), kind: 'general' }] })

        const { entries } = await listAgentSessions('a', adminActor)

        // The row the access check resolved, which an alias like `foreman` names too.
        expect(historyCall(f => f.kind === 'thread')?.slice(3)).toEqual([{ agent_id: 'agent-1', kind: 'thread', archived_at: { isNull: true }, source: undefined }, { column: 'updated_at', ascending: false }, SESSION_HISTORY_LIMIT])
        expect(entries.map(e => [e.id, e.kind])).toEqual([
            ['t1', 'thread'],
            ['g', 'general'],
        ])
    })

    it('asks the table for the sources of the filter, and leaves the General out of a filtered list', async () => {
        history({})

        await listAgentSessions('a', adminActor, 'automations')
        expect(historyCall(f => f.kind === 'thread')?.[3]).toMatchObject({ source: ['schedule', 'trigger'] })

        vi.mocked(selectMany).mockClear()
        await listAgentSessions('a', adminActor, 'chats')
        expect(historyCall(f => f.kind === 'thread')?.[3]).toMatchObject({ source: ['dashboard', 'builder', 'delegate', 'api'] })
        expect(historyCall(f => f.kind === 'general')).toBeUndefined()
    })

    it('does not bring back as engine-only the conversations of other coworkers whose row is past the page (RER-282)', async () => {
        const fromPeers = Array.from({ length: 300 }, (_, i) => engineSession(`peer-${i}`, minutesAgo(i * 2)))
        history({ threads: fullPageOf('schedule'), mirrored: fromPeers.map(s => s.id) })
        vi.mocked(listSessions).mockResolvedValue(fromPeers as never)

        const { entries } = await listAgentSessions('a', adminActor)

        expect(entries.filter(e => e.id === null)).toEqual([])
        expect(entries).toHaveLength(SESSION_HISTORY_LIMIT)
    })

    it('still lists a conversation another coworker opened that has no row yet, inside the window of a full page', async () => {
        history({ threads: fullPageOf('schedule'), mirrored: [] })
        vi.mocked(listSessions).mockResolvedValue([engineSession('fresh', minutesAgo(1)), engineSession('too-old', minutesAgo(SESSION_HISTORY_LIMIT + 50)), engineSession('mine', minutesAgo(1), null)] as never)

        const { entries } = await listAgentSessions('a', adminActor)

        expect(entries.filter(e => e.id === null).map(e => e.engineSessionId)).toEqual(['fresh'])
        expect(entries).toHaveLength(SESSION_HISTORY_LIMIT)
    })

    it('leaves the engine-only conversations of other coworkers out of the automations', async () => {
        history({})
        vi.mocked(listSessions).mockResolvedValue([engineSession('fresh', minutesAgo(1))] as never)

        expect((await listAgentSessions('a', adminActor, 'automations')).entries).toEqual([])
    })

    it('asks the Box only for a filter that can keep a conversation another coworker opened', async () => {
        history({})

        await listAgentSessions('a', adminActor, 'automations')
        expect(resolveAgentTarget).not.toHaveBeenCalled()
        expect(listSessions).not.toHaveBeenCalled()

        await listAgentSessions('a', adminActor, 'all')
        expect(resolveAgentTarget).toHaveBeenCalledTimes(1)
        expect(listSessions).toHaveBeenCalledTimes(1)
    })

    it('keeps the conversations other coworkers opened out of Chats, and in All (RER-125)', async () => {
        history({})
        vi.mocked(listSessions).mockResolvedValue([engineSession('fresh', minutesAgo(1))] as never)

        expect((await listAgentSessions('a', adminActor, 'chats')).entries).toEqual([])
        expect(listSessions).not.toHaveBeenCalled()
        expect((await listAgentSessions('a', adminActor, 'all')).entries.map(e => e.engineSessionId)).toEqual(['fresh'])
    })

    it('reads the next page up to its cursor, without the General again', async () => {
        const before = minutesAgo(250)
        history({ threads: [session('a', 'older', minutesAgo(300))], general: [{ ...session('a', 'g', minutesAgo(9000)), kind: 'general' }] })

        const page = await listAgentSessions('a', adminActor, 'all', before)

        expect(historyCall(f => f.kind === 'thread')?.[3]).toMatchObject({ updated_at: { lte: before } })
        expect(historyCall(f => f.kind === 'general')).toBeUndefined()
        expect(page).toEqual({ entries: [expect.objectContaining({ id: 'older' })], before: null })
    })

    it('points to the oldest thread it returns while older ones may remain', async () => {
        history({ threads: fullPageOf('schedule') })
        expect((await listAgentSessions('a', adminActor)).before).toBe(minutesAgo(SESSION_HISTORY_LIMIT - 1))

        history({ threads: [session('a', 't1', minutesAgo(5))] })
        expect((await listAgentSessions('a', adminActor)).before).toBeNull()
    })

    it('points before the thread a conversation another coworker opened pushed out of the page', async () => {
        history({ threads: fullPageOf('schedule'), mirrored: [] })
        vi.mocked(listSessions).mockResolvedValue([engineSession('fresh', minutesAgo(1))] as never)

        const page = await listAgentSessions('a', adminActor)

        expect(page.entries.map(e => e.engineSessionId)).not.toContain('engine-schedule-199')
        expect(page.before).toBe(minutesAgo(SESSION_HISTORY_LIMIT - 2))
    })

    it('past the first page, lists the conversations another coworker opened in its window that have no row yet', async () => {
        history({ threads: [session('a', 'older', minutesAgo(150))], mirrored: ['adopted'] })
        vi.mocked(listSessions).mockResolvedValue([engineSession('newer', minutesAgo(50)), engineSession('adopted', minutesAgo(120)), engineSession('lone', minutesAgo(130))] as never)

        const { entries } = await listAgentSessions('a', adminActor, 'all', minutesAgo(100))

        expect(entries.filter(e => e.id === null).map(e => e.engineSessionId)).toEqual(['lone'])
    })
})
