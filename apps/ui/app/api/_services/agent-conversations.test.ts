// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { history, minutesAgo, reached, session } from './conversation.harness'
import { normalizeNotificationPrefs } from '@rerun/contracts'
import { assertAgentAccess } from '@/app/api/_auth/access'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { resolveAgentTarget } from '@/app/api/_services/chat.service'
import { readNotificationPrefs } from '@/app/api/_services/notification-prefs.service'
import { createClient } from '@/supabase/server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany } from '@/supabase/supabase-helpers'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { listAgentConversations } from './conversation.service'
import { SESSION_HISTORY_LIMIT } from './session-history.service'

const ctx = { userId: 'admin', role: 'admin', boxScope: 'all', supabase: {}, workspace: { id: 7 } } as unknown as WorkspaceContext

describe('listAgentConversations', () => {
    const asMember = { ...ctx, userId: 'me' } as WorkspaceContext

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(assertAgentAccess).mockResolvedValue(reached())
        vi.mocked(resolveAgentTarget).mockRejectedValue(new Error('no box'))
        vi.mocked(createServiceRoleClient).mockReturnValue({} as never)
    })

    function unseenRuns(result: { data: { session_id: string; agent_id: string }[] | null; error: unknown }) {
        vi.mocked(createClient).mockResolvedValue({ rpc: vi.fn().mockResolvedValue(result) } as never)
    }

    it('marks a conversation whose run finished since the last read, for this agent only', async () => {
        history({ threads: [session('a', 's1', '2026-10-26T10:00:00Z'), session('a', 's2', '2026-10-25T10:00:00Z')] })
        unseenRuns({ data: [{ session_id: 's1', agent_id: 'a' }, { session_id: 's2', agent_id: 'b' }], error: null })

        const conversations = await listAgentConversations(asMember, 'a')

        expect(conversations.map(c => [c.id, c.unseen])).toEqual([
            ['s1', true],
            ['s2', false],
        ])
    })

    // RER-927: the app's New section is what the web's tile counts.
    it('marks nothing under « Only when I am needed », unless the coworker is set to « All activity »', async () => {
        history({ threads: [session('a', 's1', '2026-10-26T10:00:00Z')] })
        unseenRuns({ data: [{ session_id: 's1', agent_id: 'a' }], error: null })
        vi.mocked(readNotificationPrefs).mockResolvedValueOnce(normalizeNotificationPrefs({ version: 2, scope: 'needed' }))

        expect((await listAgentConversations(asMember, 'a')).map(c => c.unseen)).toEqual([false])
        expect(readNotificationPrefs).toHaveBeenCalledWith('me', 7)

        history({ threads: [session('a', 's1', '2026-10-26T10:00:00Z')] })
        vi.mocked(readNotificationPrefs).mockResolvedValueOnce(normalizeNotificationPrefs({ version: 2, scope: 'needed', coworkers: { a: { mode: 'everything' } } }))

        expect((await listAgentConversations(asMember, 'a')).map(c => c.unseen)).toEqual([true])
    })

    it('leaves unseen out rather than failing when the settings cannot be read', async () => {
        history({ threads: [session('a', 's1', '2026-10-26T10:00:00Z')] })
        unseenRuns({ data: [{ session_id: 's1', agent_id: 'a' }], error: null })
        vi.mocked(readNotificationPrefs).mockRejectedValueOnce(new Error('users down'))

        const [conversation] = await listAgentConversations(asMember, 'a')

        expect(conversation.id).toBe('s1')
        expect(conversation).not.toHaveProperty('unseen')
    })

    it('says what a waiting conversation asks, from the notification that flipped it', async () => {
        history({
            threads: [session('a', 's1', '2026-10-26T10:00:00Z', 'awaiting_approval'), session('a', 's2', '2026-10-25T10:00:00Z')],
            notifications: [{ agent_id: 'a', engine_session_id: 'engine-s1', kind: 'approval', message: ' Send the email to Malt? ', metadata: null, recipients: { me: 'mine' } }],
        })
        unseenRuns({ data: [], error: null })

        const conversations = await listAgentConversations(asMember, 'a')

        expect(conversations.map(c => [c.id, c.ask])).toEqual([
            ['s1', 'Send the email to Malt?'],
            ['s2', null],
        ])
        expect(vi.mocked(selectMany).mock.calls.find(call => call[1] === 'notifications')?.[3]).toEqual({ agent_id: { in: ['a'] }, engine_session_id: { in: ['engine-s1'] }, kind: { neq: 'done' }, event: { neq: 'member.mentioned' } })
    })

    it('leaves unseen out rather than failing when the read state cannot be fetched', async () => {
        history({ threads: [session('a', 's1', '2026-10-26T10:00:00Z')] })
        unseenRuns({ data: null, error: new Error('rpc down') })

        const [conversation] = await listAgentConversations(asMember, 'a')

        expect(conversation).not.toHaveProperty('unseen')
        expect(vi.mocked(selectMany).mock.calls.some(call => call[1] === 'notifications')).toBe(false)
    })

    it('keeps the General for the app even when it is older than every thread of the page', async () => {
        history({ threads: Array.from({ length: SESSION_HISTORY_LIMIT }, (_, i) => session('a', `t${i}`, minutesAgo(i))), general: [{ ...session('a', 'g', '2026-01-01T00:00:00Z'), kind: 'general' }] })
        unseenRuns({ data: [], error: null })

        const conversations = await listAgentConversations(asMember, 'a')

        expect(conversations.find(c => c.kind === 'general')?.id).toBe('g')
    })

    it('exposes the kind and the opening time of every conversation in the history', async () => {
        history({ general: [{ ...session('a', 'g', '2026-11-08T10:00:00Z'), kind: 'general' }] })
        unseenRuns({ data: [], error: null })

        const conversations = await listAgentConversations(asMember, 'a')

        expect(conversations.map(c => [c.id, c.kind, c.createdAt])).toEqual([['g', 'general', '2026-11-08T10:00:00Z']])
    })

    it('gives the app what a thread opened with, so General shows it as the web does', async () => {
        history({ threads: [{ ...session('a', 't', '2026-11-08T10:00:00Z'), first_message: 'Plan the posts' }] })
        unseenRuns({ data: [], error: null })

        const conversations = await listAgentConversations(asMember, 'a')

        expect(conversations.map(c => c.firstMessage)).toEqual(['Plan the posts'])
    })
})
