// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { adminActor, reached, session } from './conversation.harness'
import { MESSAGE_PAGE_TURNS } from '@rerun/contracts'
import { assertAgentAccess, assertSessionInWorkspace, visibleSpaceIds, type Actor } from '@/app/api/_auth/access'
import { AuthorizationError, type WorkspaceContext } from '@/app/api/_auth/ownership'
import { createSessionRow, getSessionEngineContext, lastRunError, listSessionRuns, readUsageSeed, resolveAgentTarget, updateSessionStatus } from '@/app/api/_services/chat.service'
import { transformEngineMessages } from '@/lib/chat/engine-history'
import { cancelRun, deleteSession, EngineRequestError, getSession, getSessionMessagePage, getSessionMessages, listRuns, listSessions, listSkillProposals, supportsSessionArchive } from '@/lib/engine/client'
import { createClient } from '@/supabase/server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { fakeSupabase } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { adoptEngineSession, cancelSessionRuns, clearGeneralConversation, deleteConversation, finalizeSession, listPendingCards, listWorkspaceConversationOverview, markSessionsHandled, readSessionPage, readSessionSnapshot, readSessionTail, renameSession, searchWorkspaceConversations } from './conversation.service'
import { EMPTY_SESSION_SNAPSHOT } from '@/lib/chat/session-snapshot'

const ctx = { userId: 'admin', role: 'admin', boxScope: 'all', supabase: {}, workspace: { id: 7 } } as unknown as WorkspaceContext
const memberCtx = { ...ctx, userId: 'member', role: 'member' } as WorkspaceContext

type Preview = { agent_id: string; session_id: string | null; title: string | null; status: string | null; updated_at: string | null; last_message: string | null; last_message_from: string | null; last_message_at: string | null; last_message_author_id: string | null }

function preview(agentId: string, sessionId: string, updatedAt: string, status = 'idle', last: Partial<Preview> = {}): Preview {
    return { agent_id: agentId, session_id: sessionId, title: `${sessionId} title`, status, updated_at: updatedAt, last_message: null, last_message_from: null, last_message_at: null, last_message_author_id: null, ...last }
}

const quiet = (agentId: string): Preview => ({ agent_id: agentId, session_id: null, title: null, status: null, updated_at: null, last_message: null, last_message_from: null, last_message_at: null, last_message_author_id: null })

const rpc = vi.fn()

// The previews come from the caller's `coworker_previews`; selectMany answers in order: the agents, the
// pending count, the Generals, then the engine ids and sources of the latest conversations.
function answers(agents: { id: string }[], previews: Preview[], pending: { agent_id: string }[], generals: { id: string; agent_id: string }[] = []) {
    rpc.mockResolvedValueOnce({ data: previews, error: null })
    vi.mocked(createClient).mockResolvedValue({ rpc } as never)
    const details = previews.flatMap(row => (row.session_id ? [{ id: row.session_id, engine_session_id: `engine-${row.session_id}`, source: 'dashboard' }] : []))
    vi.mocked(selectMany)
        .mockResolvedValueOnce({ data: agents, error: null } as never)
        .mockResolvedValueOnce({ data: pending, error: null } as never)
        .mockResolvedValueOnce({ data: generals, error: null } as never)
        .mockResolvedValueOnce({ data: details, error: null } as never)
}

describe('listWorkspaceConversationOverview', () => {
    beforeEach(() => vi.clearAllMocks())

    it('keeps the latest conversation of each agent, read once per coworker', async () => {
        answers([{ id: 'a' }, { id: 'b' }], [preview('a', 's3', '2026-09-18T10:00:00Z'), preview('b', 's2', '2026-09-17T10:00:00Z')], [])

        const overview = await listWorkspaceConversationOverview(ctx)

        expect(overview.map(row => [row.agentId, row.latest?.id, row.latest?.engineSessionId])).toEqual([
            ['a', 's3', 'engine-s3'],
            ['b', 's2', 'engine-s2'],
        ])
        expect(rpc).toHaveBeenCalledWith('coworker_previews', { p_workspace_id: 7 })
        expect(vi.mocked(selectMany).mock.calls[3][3]).toEqual({ id: ['s3', 's2'] })
    })

    it('reports an agent nobody has talked to with a null latest', async () => {
        answers([{ id: 'a' }, { id: 'quiet' }], [preview('a', 's1', '2026-09-18T10:00:00Z'), quiet('quiet')], [])

        const overview = await listWorkspaceConversationOverview(ctx)

        expect(overview.find(row => row.agentId === 'quiet')).toEqual({ agentId: 'quiet', latest: null, pending: 0, generalSessionId: null })
    })

    // The Home says "You:" to the member who wrote the last message, never to their teammates.
    it('carries the last thing said, marked as the caller\'s own only when they wrote it', async () => {
        answers(
            [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
            [
                preview('a', 's1', '2026-09-18T10:00:00Z', 'idle', { last_message: 'Send it', last_message_from: 'user', last_message_author_id: 'admin' }),
                preview('b', 's2', '2026-09-18T10:00:00Z', 'idle', { last_message: 'Send it', last_message_from: 'user', last_message_author_id: 'teammate' }),
                preview('c', 's3', '2026-09-18T10:00:00Z', 'idle', { last_message: 'Done, sent.', last_message_from: 'agent' }),
                preview('d', 's4', '2026-09-18T10:00:00Z'),
            ],
            []
        )

        const overview = await listWorkspaceConversationOverview(ctx)

        expect(overview.map(row => row.latest?.lastMessage)).toEqual([{ text: 'Send it', mine: true }, { text: 'Send it', mine: false }, { text: 'Done, sent.', mine: false }, null])
    })

    // The app opens a coworker on its General, whichever conversation moved last.
    it('names each coworker\'s General, read for the coworkers alone', async () => {
        answers([{ id: 'a' }, { id: 'b' }], [preview('a', 'thread-1', '2026-09-18T10:00:00Z'), quiet('b')], [], [{ id: 'general-a', agent_id: 'a' }])

        const overview = await listWorkspaceConversationOverview(ctx)

        expect(overview.map(row => [row.agentId, row.latest?.id ?? null, row.generalSessionId])).toEqual([
            ['a', 'thread-1', 'general-a'],
            ['b', null, null],
        ])
        expect(vi.mocked(selectMany).mock.calls[2][3]).toEqual({ agent_id: ['a', 'b'], kind: 'general' })
    })

    it('counts the pending conversations per agent', async () => {
        answers([{ id: 'a' }, { id: 'b' }], [preview('a', 's1', '2026-09-18T10:00:00Z', 'awaiting_question'), quiet('b')], [{ agent_id: 'a' }, { agent_id: 'a' }, { agent_id: 'b' }])

        const overview = await listWorkspaceConversationOverview(ctx)

        expect(overview.map(row => row.pending)).toEqual([2, 1])
    })

    it('asks only for the agents of this workspace, and never touches a Box', async () => {
        answers([{ id: 'a' }], [preview('a', 's1', '2026-09-18T10:00:00Z')], [])

        await listWorkspaceConversationOverview(ctx)

        expect(vi.mocked(selectMany).mock.calls[0][3]).toEqual({ workspace_id: 7, kind: 'coworker' })
        expect(vi.mocked(selectMany).mock.calls[1][3]).toMatchObject({ agent_id: ['a'] })
    })

    it('leaves out the coworkers of a Box the member does not reach, without asking for their conversations', async () => {
        vi.mocked(visibleSpaceIds).mockResolvedValueOnce(new Set(['open']))
        answers([{ id: 'a', space_id: 'open' }, { id: 'hidden', space_id: 'closed' }] as never, [preview('a', 's1', '2026-09-18T10:00:00Z'), preview('hidden', 's9', '2026-09-19T10:00:00Z')], [])

        const overview = await listWorkspaceConversationOverview(memberCtx)

        expect(overview.map(row => row.agentId)).toEqual(['a'])
        expect(vi.mocked(selectMany).mock.calls[1][3]).toMatchObject({ agent_id: ['a'] })
        expect(vi.mocked(selectMany).mock.calls[3][3]).toEqual({ id: ['s1'] })
    })

    it('does not query anything else when the workspace has no agent', async () => {
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [], error: null } as never)

        expect(await listWorkspaceConversationOverview(ctx)).toEqual([])
        expect(selectMany).toHaveBeenCalledTimes(1)
        expect(rpc).not.toHaveBeenCalled()
    })
})

describe('listPendingCards', () => {
    beforeEach(() => vi.clearAllMocks())

    const memberActor: Actor = { kind: 'user', userId: 'member', workspaceId: 7, role: 'member', boxScope: 'assigned' }
    const conn = { baseUrl: 'https://engine.test', apiKey: null }
    const question = { role: 'assistant', parts: [{ type: 'text', text: 'Which tone?' }, { type: 'tool-ask_user', toolCallId: 'call-q', state: 'input-available', input: { questions: [{ question: 'Which tone?', options: ['Formal', 'Casual'] }] } }] }

    it("reads the cards of the coworkers the member reaches, each with what it asks, as that member", async () => {
        vi.mocked(createServiceRoleClient).mockReturnValue({} as never)
        vi.mocked(visibleSpaceIds).mockResolvedValueOnce(new Set(['open']))
        vi.mocked(selectMany)
            .mockResolvedValueOnce({ data: [{ id: 'a', name: 'Writer', space_id: 'open' }, { id: 'hidden', name: 'Hidden', space_id: 'closed' }], error: null } as never)
            .mockResolvedValueOnce({ data: [{ id: 's1', agent_id: 'a', title: 'Newsletter', status: 'awaiting_question', updated_at: '2026-11-20T10:00:00Z' }], error: null } as never)
        vi.mocked(getSessionEngineContext).mockResolvedValue({ agentId: 'a', conn, engineAgentId: 'engine-a', engineSessionId: 'engine-s1' })
        vi.mocked(getSessionMessagePage).mockResolvedValue({ messages: [], olderCursor: null })
        vi.mocked(transformEngineMessages).mockReturnValue([question] as never)
        vi.mocked(listSkillProposals).mockResolvedValue([])

        const cards = await listPendingCards(memberActor)

        expect(vi.mocked(selectMany).mock.calls[1][3]).toEqual({ agent_id: ['a'], status: ['awaiting_question', 'awaiting_approval', 'awaiting_connector'], archived_at: { isNull: true } })
        expect(getSessionEngineContext).toHaveBeenCalledWith('s1', memberActor)
        expect(getSessionMessagePage).toHaveBeenCalledWith(conn, 'engine-a', 'engine-s1', { turns: 1 })
        expect(cards).toEqual([{ sessionId: 's1', agentId: 'a', agentName: 'Writer', title: 'Newsletter', status: 'awaiting_question', updatedAt: '2026-11-20T10:00:00Z', peek: expect.objectContaining({ pending: expect.objectContaining({ kind: 'question', toolCallId: 'call-q' }), ask: 'Which tone?' }) }])
    })

    it('leaves out a card it could not read rather than failing the whole list', async () => {
        vi.mocked(createServiceRoleClient).mockReturnValue({} as never)
        vi.mocked(selectMany)
            .mockResolvedValueOnce({ data: [{ id: 'a', name: 'Writer', space_id: null }], error: null } as never)
            .mockResolvedValueOnce({ data: [{ id: 's1', agent_id: 'a', title: 'Gone', status: 'awaiting_approval', updated_at: '2026-11-20T10:00:00Z' }], error: null } as never)
        vi.mocked(getSessionEngineContext).mockRejectedValue(new Error('engine away'))

        expect(await listPendingCards(adminActor)).toEqual([])
    })

    it('leaves out a card whose machine did not answer, never shows it as asking nothing', async () => {
        vi.mocked(createServiceRoleClient).mockReturnValue({} as never)
        vi.mocked(selectMany)
            .mockResolvedValueOnce({ data: [{ id: 'a', name: 'Writer', space_id: null }], error: null } as never)
            .mockResolvedValueOnce({ data: [{ id: 's1', agent_id: 'a', title: 'Asleep', status: 'awaiting_question', updated_at: '2026-11-20T10:00:00Z' }], error: null } as never)
        vi.mocked(getSessionEngineContext).mockResolvedValue({ agentId: 'a', conn, engineAgentId: 'engine-a', engineSessionId: 'engine-s1' })
        vi.mocked(getSessionMessagePage).mockRejectedValue(new Error('fetch failed'))
        vi.mocked(listSkillProposals).mockResolvedValue([])

        expect(await listPendingCards(adminActor)).toEqual([])
    })
})

describe('finalizeSession', () => {
    beforeEach(() => vi.clearAllMocks())

    // RER-78: a stream reconnection that settles after the run ended on a question card used to write
    // `idle` over the `awaiting_question` the hub had just written, and the card vanished.
    it.each(['idle', 'error'] as const)('a settled reconnection only moves a session still working, to %s', async status => {
        const db = fakeSupabase()
        withServiceRole(db)

        await finalizeSession('s1', status, { onlyWhileWorking: true })

        expect(updateSessionStatus).not.toHaveBeenCalled()
        const [write] = db.writes('sessions')
        expect(write.payload).toEqual({ status })
        expect(write.filters.map(call => call.args)).toEqual([
            ['id', 's1'],
            ['status', 'working'],
        ])
    })

    it('a stop or a closed card still ends the conversation whatever its status', async () => {
        const db = fakeSupabase()
        withServiceRole(db)

        await finalizeSession('s1', 'idle')

        expect(updateSessionStatus).toHaveBeenCalledWith('s1', 'idle')
        expect(db.writes('sessions')).toEqual([])
    })
})

describe('markSessionsHandled', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: null, error: null } as never)
    })

    it('only clears conversations of the workspace agents, even when a foreign session id is passed', async () => {
        const db = fakeSupabase()
        withServiceRole(db)
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [{ id: 'a' }, { id: 'b' }], error: null } as never)

        await markSessionsHandled(ctx, ['own-session', 'foreign-session'])

        expect(vi.mocked(selectMany).mock.calls[0][3]).toEqual({ workspace_id: 7, kind: 'coworker' })
        const [write] = db.writes('sessions')
        expect(write.payload).toEqual({ status: 'idle' })
        expect(write.filters.map(call => call.args)).toEqual([
            ['agent_id', ['a', 'b']],
            ['status', expect.arrayContaining(['awaiting_question', 'awaiting_approval', 'awaiting_connector'])],
            ['id', ['own-session', 'foreign-session']],
            ['id'],
        ])
    })

    it('clears every waiting conversation of the workspace on all, without an id filter', async () => {
        const db = fakeSupabase()
        withServiceRole(db)
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [{ id: 'a' }], error: null } as never)

        await markSessionsHandled(ctx, 'all')

        expect(db.writes('sessions')[0].filters.filter(call => call.method !== 'select').map(call => call.args[0])).toEqual(['agent_id', 'status'])
    })

    it("never clears a conversation of a coworker outside the member's Boxes, even on all", async () => {
        const db = fakeSupabase()
        withServiceRole(db)
        vi.mocked(visibleSpaceIds).mockResolvedValueOnce(new Set(['open']))
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [{ id: 'a', space_id: 'open' }, { id: 'hidden', space_id: 'closed' }], error: null } as never)

        await markSessionsHandled(memberCtx, 'all')

        expect(db.writes('sessions')[0].filters[0].args).toEqual(['agent_id', ['a']])
    })

    it('writes nothing when the workspace has no agent', async () => {
        const db = fakeSupabase()
        withServiceRole(db)
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [], error: null } as never)

        await markSessionsHandled(ctx, ['foreign-session'])

        expect(db.writes('sessions')).toHaveLength(0)
    })

    it("clears the caller's own conversations with the Chief of Staff, never another member's", async () => {
        const db = fakeSupabase(() => ({ data: [] }))
        withServiceRole(db)
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [], error: null } as never)
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { id: 'cos' }, error: null } as never)

        await markSessionsHandled(ctx, 'all')

        const [write] = db.writes('sessions')
        expect(write.filters.filter(call => call.method !== 'select').map(call => call.args)).toEqual([
            ['agent_id', ['cos']],
            ['status', expect.arrayContaining(['awaiting_question'])],
            ['owner_user_id', ctx.userId],
        ])
    })
})

describe('renameSession', () => {
    beforeEach(() => vi.clearAllMocks())

    function sessions(renamed: { id: string }[] = [{ id: 'session-1' }]) {
        const db = fakeSupabase(() => ({ data: renamed }))
        withServiceRole(db)
        vi.mocked(assertSessionInWorkspace).mockResolvedValue({ id: 'session-1', agent_id: 'a', engine_session_id: 'engine-1', engine_agent_id: 'engine-agent', updated_at: '2026-11-19T08:00:00Z', owner_user_id: null, archived_at: null })
        return db
    }

    it('writes the name without the spaces around it, on a thread only', async () => {
        const db = sessions()

        expect(await renameSession('session-1', '  Pipeline, week 46  ')).toBe(true)

        const [write] = db.writes('sessions')
        expect(write.payload).toEqual({ title: 'Pipeline, week 46' })
        expect(write.filters.map(call => call.args)).toEqual([['id', 'session-1'], ['kind', 'thread'], ['id']])
    })

    it('cuts a name longer than a title can be', async () => {
        const db = sessions()

        await renameSession('session-1', 'x'.repeat(200))

        expect(db.writes('sessions')[0].payload).toEqual({ title: 'x'.repeat(80) })
    })

    it('refuses a blank name before reading anything', async () => {
        const db = sessions()

        expect(await renameSession('session-1', '   ')).toBe(false)

        expect(assertSessionInWorkspace).not.toHaveBeenCalled()
        expect(db.writes('sessions')).toEqual([])
    })

    it('says no when the row is General, which the write leaves untouched', async () => {
        sessions([])

        expect(await renameSession('session-1', 'Mine')).toBe(false)
    })

    it('throws when the write fails, rather than answering as General would', async () => {
        sessions()
        withServiceRole(fakeSupabase(() => ({ data: null, error: { message: 'connection lost' } })))

        await expect(renameSession('session-1', 'Mine')).rejects.toThrow('connection lost')
    })

    it('writes nothing on a conversation the caller does not reach', async () => {
        const db = sessions()
        vi.mocked(assertSessionInWorkspace).mockRejectedValue(new AuthorizationError('sessionNotFound'))

        await expect(renameSession('foreign-session', 'Mine')).rejects.toBeInstanceOf(AuthorizationError)

        expect(db.writes('sessions')).toEqual([])
    })
})

describe('clearGeneralConversation', () => {
    const conn = { baseUrl: 'http://engine', apiKey: 'key' }

    function conversation(kind: 'general' | 'thread', ownerUserId: string | null = 'admin') {
        vi.mocked(assertSessionInWorkspace).mockResolvedValue({ id: 'general-1', agent_id: 'cos-1', engine_session_id: 'engine-general', engine_agent_id: 'foreman', updated_at: '2026-12-04T08:00:00Z', owner_user_id: ownerUserId, archived_at: null })
        vi.mocked(selectMaybeSingle).mockResolvedValue({ data: { kind }, error: null } as never)
        vi.mocked(getSessionEngineContext).mockResolvedValue({ agentId: 'cos-1', conn, engineAgentId: 'foreman', engineSessionId: 'engine-general' } as never)
        vi.mocked(supportsSessionArchive).mockResolvedValue(true)
        const db = fakeSupabase()
        withServiceRole(db)
        return db
    }

    beforeEach(() => vi.clearAllMocks())

    it('deletes what was said on the machine, then the row and its copy for the shipped builds', async () => {
        const db = conversation('general')

        expect(await clearGeneralConversation('general-1', adminActor)).toBe(true)

        expect(deleteSession).toHaveBeenCalledWith(conn, 'foreman', 'engine-general')
        expect(db.writes('sessions')).toEqual([{ method: 'delete', payload: undefined, filters: [{ table: 'sessions', method: 'eq', args: ['id', 'general-1'] }] }])
        expect(db.writes('foreman_conversations').map(write => write.method)).toEqual(['delete'])
    })

    it('still clears a General the machine no longer holds', async () => {
        const db = conversation('general')
        vi.mocked(deleteSession).mockRejectedValue(new EngineRequestError('session not found', 404))

        expect(await clearGeneralConversation('general-1', adminActor)).toBe(true)

        expect(db.writes('sessions').map(write => write.method)).toEqual(['delete'])
    })

    it('leaves a thread to Delete', async () => {
        const db = conversation('thread')

        expect(await clearGeneralConversation('general-1', adminActor)).toBe(false)

        expect(deleteSession).not.toHaveBeenCalled()
        expect(db.writes('sessions')).toEqual([])
    })

    it('never clears a General every member shares', async () => {
        const db = conversation('general', null)

        expect(await clearGeneralConversation('general-1', adminActor)).toBe(false)

        expect(deleteSession).not.toHaveBeenCalled()
        expect(db.writes('sessions')).toEqual([])
    })

    it('keeps everything on a machine that predates deleting a conversation', async () => {
        const db = conversation('general')
        vi.mocked(supportsSessionArchive).mockResolvedValue(false)

        await expect(clearGeneralConversation('general-1', adminActor)).rejects.toMatchObject({ code: 'conversationDeleteEngineOutdated' })

        expect(deleteSession).not.toHaveBeenCalled()
        expect(db.writes('sessions')).toEqual([])
    })

    it('reaches nothing of another member', async () => {
        const db = conversation('general')
        vi.mocked(assertSessionInWorkspace).mockRejectedValue(new AuthorizationError('sessionNotFound'))

        await expect(clearGeneralConversation('general-1', adminActor)).rejects.toBeInstanceOf(AuthorizationError)

        expect(db.writes('sessions')).toEqual([])
    })

    it('leaves deleteConversation refusing General', async () => {
        const db = conversation('general')

        expect(await deleteConversation('general-1', adminActor)).toBe(false)

        expect(db.writes('sessions')).toEqual([])
    })
})

describe('cancelSessionRuns', () => {
    beforeEach(() => vi.clearAllMocks())

    const conn = { url: 'http://box', key: 'k' }

    it('cancels every running run of the conversation, and only those', async () => {
        vi.mocked(getSessionEngineContext).mockResolvedValue({ conn, engineAgentId: 'engine-agent', engineSessionId: 'es-1' } as never)
        vi.mocked(listRuns).mockResolvedValue([
            { id: 'r1', sessionId: 'es-1', status: 'running' },
            { id: 'r2', sessionId: 'es-1', status: 'completed' },
            { id: 'r3', sessionId: 'es-2', status: 'running' },
            { id: 'r4', sessionId: 'es-1', status: 'running' },
        ] as never)
        vi.mocked(cancelRun).mockResolvedValue(undefined as never)

        await cancelSessionRuns('session-1')

        expect(vi.mocked(cancelRun).mock.calls.map(call => call[2])).toEqual(['r1', 'r4'])
    })

    it('keeps going when one cancellation fails', async () => {
        vi.mocked(getSessionEngineContext).mockResolvedValue({ conn, engineAgentId: 'engine-agent', engineSessionId: 'es-1' } as never)
        vi.mocked(listRuns).mockResolvedValue([
            { id: 'r1', sessionId: 'es-1', status: 'running' },
            { id: 'r2', sessionId: 'es-1', status: 'running' },
        ] as never)
        vi.mocked(cancelRun).mockRejectedValueOnce(new Error('box down')).mockResolvedValueOnce(undefined as never)

        await expect(cancelSessionRuns('session-1')).resolves.toBeUndefined()
        expect(cancelRun).toHaveBeenCalledTimes(2)
    })

    it('does not reach the Box for a conversation it cannot resolve', async () => {
        vi.mocked(getSessionEngineContext).mockResolvedValue(null as never)

        await cancelSessionRuns('session-1')

        expect(listRuns).not.toHaveBeenCalled()
    })
})

describe('adoptEngineSession', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        withServiceRole(fakeSupabase())
        vi.mocked(assertAgentAccess).mockResolvedValue(reached())
        vi.mocked(resolveAgentTarget).mockResolvedValue({ conn: {}, engineAgentId: 'engine-agent' } as never)
        vi.mocked(createSessionRow).mockResolvedValue('new-session' as never)
    })

    it('returns the existing mirror row without asking the Box', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValueOnce({ data: { id: 'mirrored' }, error: null } as never)

        await expect(adoptEngineSession('agent-1', 'es-1', 'Title')).resolves.toBe('mirrored')
        expect(listSessions).not.toHaveBeenCalled()
        expect(createSessionRow).not.toHaveBeenCalled()
    })

    it('mirrors no session the Box does not hold for this agent', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValueOnce({ data: null, error: null } as never)
        vi.mocked(getSession).mockResolvedValue(null as never)
        vi.mocked(listSessions).mockResolvedValue([] as never)

        await expect(adoptEngineSession('agent-1', 'someone-elses-session', 'Title')).rejects.toThrow('Conversation not found')
        expect(createSessionRow).not.toHaveBeenCalled()
    })

    it('refuses an agent from another workspace before any read', async () => {
        vi.mocked(assertAgentAccess).mockRejectedValueOnce(new Error('Agent not found'))

        await expect(adoptEngineSession('agent-1', 'es-1', 'Title')).rejects.toThrow('Agent not found')
        expect(selectMaybeSingle).not.toHaveBeenCalled()
    })

    it('resolves the origin agent within the workspace only', async () => {
        vi.mocked(selectMaybeSingle)
            .mockResolvedValueOnce({ data: null, error: null } as never)
            .mockResolvedValueOnce({ data: { id: 'origin-agent' }, error: null } as never)
        vi.mocked(getSession).mockResolvedValue({ id: 'es-1', originAgentId: 'engine-origin', source: 'agent' } as never)

        await expect(adoptEngineSession('agent-1', 'es-1', 'Title')).resolves.toBe('new-session')

        expect(assertAgentAccess).toHaveBeenCalledWith('agent-1', 'use', undefined)
        expect(resolveAgentTarget).toHaveBeenCalledWith('agent-1', 'use', adminActor)
        expect(listSessions).not.toHaveBeenCalled()

        expect(vi.mocked(selectMaybeSingle).mock.calls[1][1]).toBe('agents')
        expect(vi.mocked(selectMaybeSingle).mock.calls[1][3]).toEqual({ engine_agent_id: 'engine-origin', workspace_id: 7 })
        expect(createSessionRow).toHaveBeenCalledWith('agent-1', 'es-1', 'Title', 'origin-agent', 'agent')
    })

    it('adopts a session with no origin agent without looking one up', async () => {
        vi.mocked(selectMaybeSingle).mockResolvedValueOnce({ data: null, error: null } as never)
        vi.mocked(getSession).mockResolvedValue(null)
        vi.mocked(listSessions).mockResolvedValue([{ id: 'es-1', source: 'dashboard' }] as never)

        await adoptEngineSession('agent-1', 'es-1', 'Title')

        expect(selectMaybeSingle).toHaveBeenCalledTimes(1)
        expect(createSessionRow).toHaveBeenCalledWith('agent-1', 'es-1', 'Title', null, 'dashboard')
    })
})

describe('readSessionSnapshot', () => {
    const conn = { url: 'http://box', key: 'k' }
    const lastDone = { id: 'r1', sessionId: 'es-1', status: 'done' }

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(getSessionEngineContext).mockResolvedValue({ conn, engineAgentId: 'engine-agent', engineSessionId: 'es-1' } as never)
        vi.mocked(getSessionMessagePage).mockResolvedValue({ messages: [{ id: 'm1' }], olderCursor: 'm1' } as never)
        vi.mocked(transformEngineMessages).mockReturnValue([{ id: 'h1' }] as never)
        vi.mocked(listSkillProposals).mockResolvedValue([{ id: 'p1' }] as never)
    })

    it('answers the last turns of the conversation from one resolution of the session', async () => {
        vi.mocked(listSessionRuns).mockResolvedValue({ latest: lastDone, lastDone, running: { id: 'r2' } } as never)
        vi.mocked(readUsageSeed).mockResolvedValue({ usage: { inputTokens: 3 }, provider: 'claude' } as never)
        vi.mocked(lastRunError).mockReturnValue(null)

        await expect(readSessionSnapshot('session-1')).resolves.toEqual({ messages: [{ id: 'h1' }], olderCursor: 'engine-m1', usage: { usage: { inputTokens: 3 }, provider: 'claude' }, lastError: null, activeRunId: 'r2', proposals: [{ id: 'p1' }] })
        expect(getSessionMessagePage).toHaveBeenCalledWith(conn, 'engine-agent', 'es-1', { turns: MESSAGE_PAGE_TURNS })
        expect(getSessionMessages).not.toHaveBeenCalled()
        expect(getSessionEngineContext).toHaveBeenCalledTimes(1)
        expect(readUsageSeed).toHaveBeenCalledWith(conn, 'engine-agent', lastDone)
    })

    it('keeps the transcript when the runs cannot be read', async () => {
        vi.mocked(listSessionRuns).mockRejectedValue(new Error('box down'))
        vi.mocked(lastRunError).mockReturnValue(null)

        const snapshot = await readSessionSnapshot('session-1')

        expect(snapshot.messages).toEqual([{ id: 'h1' }])
        expect(snapshot.usage).toBeNull()
        expect(snapshot.activeRunId).toBeNull()
        expect(readUsageSeed).not.toHaveBeenCalled()
    })

    it('answers an empty conversation for a session not on the engine yet', async () => {
        vi.mocked(getSessionEngineContext).mockResolvedValue({ conn, engineAgentId: 'engine-agent', engineSessionId: null } as never)

        await expect(readSessionSnapshot('session-1')).resolves.toBe(EMPTY_SESSION_SNAPSHOT)
        expect(getSessionMessagePage).not.toHaveBeenCalled()
    })
})

describe('readSessionPage and readSessionTail', () => {
    const conn = { url: 'http://box', key: 'k' }

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(getSessionEngineContext).mockResolvedValue({ conn, engineAgentId: 'engine-agent', engineSessionId: 'es-1' } as never)
        vi.mocked(transformEngineMessages).mockImplementation(rows => rows.map(row => ({ id: `engine-${row.id}` })) as never)
    })

    it('reads the turns before the first message the chat holds, its cursor in the chat\'s ids', async () => {
        vi.mocked(getSessionMessagePage).mockResolvedValue({ messages: [{ id: 'u5' }, { id: 'a5' }], olderCursor: 'u5' } as never)

        await expect(readSessionPage('session-1', 'engine-u9')).resolves.toEqual({ messages: [{ id: 'engine-u5' }, { id: 'engine-a5' }], olderCursor: 'engine-u5' })
        expect(getSessionMessagePage).toHaveBeenCalledWith(conn, 'engine-agent', 'es-1', { turns: MESSAGE_PAGE_TURNS, before: 'u9' })
    })

    it('answers null for a message gone or not from the engine', async () => {
        vi.mocked(getSessionMessagePage).mockResolvedValue(null)
        await expect(readSessionPage('session-1', 'engine-gone')).resolves.toBeNull()
        await expect(readSessionPage('session-1', 'sdk-msg-1')).resolves.toBeNull()
    })

    it('reads what follows the last message of the user on screen', async () => {
        vi.mocked(getSessionMessagePage).mockResolvedValue({ messages: [{ id: 'u9' }, { id: 'a9' }], olderCursor: 'u9' } as never)

        await expect(readSessionTail('session-1', 'engine-u9')).resolves.toEqual({ messages: [{ id: 'engine-u9' }, { id: 'engine-a9' }], olderCursor: 'engine-u9', from: 'engine-u9' })
        expect(getSessionMessagePage).toHaveBeenCalledWith(conn, 'engine-agent', 'es-1', { from: 'u9' })
    })

    it('starts over on the last turns when that message is gone', async () => {
        vi.mocked(getSessionMessagePage).mockResolvedValueOnce(null).mockResolvedValueOnce({ messages: [{ id: 'u1' }], olderCursor: null } as never)

        await expect(readSessionTail('session-1', 'engine-deleted')).resolves.toEqual({ messages: [{ id: 'engine-u1' }], olderCursor: null, from: null })
        expect(getSessionMessagePage).toHaveBeenLastCalledWith(conn, 'engine-agent', 'es-1', { turns: MESSAGE_PAGE_TURNS })
    })

    it('reads as many turns as asked for a chat that holds no message of the engine', async () => {
        vi.mocked(getSessionMessagePage).mockResolvedValue({ messages: [{ id: 'u1' }], olderCursor: null } as never)

        await readSessionTail('session-1', null, 45)

        expect(getSessionMessagePage).toHaveBeenCalledWith(conn, 'engine-agent', 'es-1', { turns: 45 })
    })
})

describe('searchWorkspaceConversations', () => {
    beforeEach(() => vi.clearAllMocks())

    // `foremanRows`: what the read of the caller's conversations with the Chief of Staff answers, when one is made.
    function found(agents: { id: string }[], rows: ReturnType<typeof session>[], foremanRows?: ReturnType<typeof session>[]) {
        vi.mocked(selectMany)
            .mockResolvedValueOnce({ data: agents, error: null } as never)
            .mockResolvedValueOnce({ data: rows, error: null } as never)
        if (foremanRows) vi.mocked(selectMany).mockResolvedValueOnce({ data: foremanRows, error: null } as never)
    }

    it('reads nothing for an empty query across the workspace', async () => {
        expect(await searchWorkspaceConversations(ctx, '  ')).toEqual([])
        expect(selectMany).not.toHaveBeenCalled()
    })

    it("matches titles literally, newest first, within the workspace's agents", async () => {
        found([{ id: 'a' }, { id: 'b' }], [session('a', 's1', '2026-09-18T10:00:00Z')], [])

        const hits = await searchWorkspaceConversations(ctx, '100%_off')

        expect(vi.mocked(selectMany).mock.calls[1].slice(3)).toEqual([{ agent_id: ['a', 'b'], archived_at: { isNull: true }, title: { ilike: '%100  off%' } }, { column: 'updated_at', ascending: false }, 20])
        expect(hits).toEqual([{ id: 's1', agentId: 'a', title: 's1 title', status: 'idle', updatedAt: '2026-09-18T10:00:00Z' }])
    })

    it("finds the caller's own conversations with the Chief of Staff, under its name, newest first", async () => {
        found([{ id: 'a' }], [session('a', 's1', '2026-09-18T10:00:00Z')], [session('cos-1', 's9', '2026-09-19T10:00:00Z')])

        const hits = await searchWorkspaceConversations(ctx, 'plan')

        expect(vi.mocked(selectMany).mock.calls[2][3]).toEqual({ agent_id: 'cos-1', owner_user_id: ctx.userId, archived_at: { isNull: true }, title: { ilike: '%plan%' } })
        expect(hits.map(hit => [hit.id, hit.agentId])).toEqual([
            ['s9', 'foreman'],
            ['s1', 'a'],
        ])
    })

    it("lists an agent's latest conversations when nothing is typed", async () => {
        found([{ id: 'a' }, { id: 'b' }], [])

        await searchWorkspaceConversations(ctx, '', 'b')

        expect(vi.mocked(selectMany).mock.calls[1].slice(3)).toEqual([{ agent_id: ['b'], archived_at: { isNull: true } }, { column: 'updated_at', ascending: false }, 8])
    })

    it("finds nothing on a coworker of a Box the member does not reach, without reading its conversations", async () => {
        vi.mocked(visibleSpaceIds).mockResolvedValueOnce(new Set(['open']))
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [{ id: 'a', space_id: 'open' }, { id: 'hidden', space_id: 'closed' }], error: null } as never)

        expect(await searchWorkspaceConversations(memberCtx, 'report', 'hidden')).toEqual([])
        expect(selectMany).toHaveBeenCalledTimes(1)
    })

    it('finds nothing on an agent of another workspace, without reading its conversations', async () => {
        vi.mocked(selectMany).mockResolvedValueOnce({ data: [{ id: 'a' }], error: null } as never)

        expect(await searchWorkspaceConversations(ctx, 'report', 'elsewhere')).toEqual([])
        expect(selectMany).toHaveBeenCalledTimes(1)
    })
})
