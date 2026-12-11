import { vi } from 'vitest'

import type { Actor } from '@/app/api/_auth/access'
import { selectMany } from '@/supabase/supabase-helpers'

// What the tests of conversation.service, session-history.service and general-threads.service stand on:
// the mocked Supabase helpers, access checks, chat service and engine client, an admin of workspace 7,
// and the history reads. Imported before the services, so its mocks apply to them.

vi.mock('@/supabase/supabase-helpers', () => ({ selectMany: vi.fn(), selectMaybeSingle: vi.fn() }))
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/lib/i18n/recipient-locale', () => ({ recipientLocale: vi.fn(async () => 'en') }))
vi.mock('@/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/foreman/agent-row', () => ({ ensureForemanAgentRow: vi.fn(async () => 'cos-1') }))
vi.mock('@/app/api/_services/notification-prefs.service', async () => {
    const { DEFAULT_NOTIFICATION_PREFS } = await import('@/lib/notifications/prefs')
    return { readNotificationPrefs: vi.fn(async () => DEFAULT_NOTIFICATION_PREFS) }
})
vi.mock('@/app/api/_auth/access', async importOriginal => {
    const actual = await importOriginal<typeof import('@/app/api/_auth/access')>()
    return { ...actual, assertAgentAccess: vi.fn(), assertSessionInWorkspace: vi.fn(), visibleSpaceIds: vi.fn(actual.visibleSpaceIds) }
})
vi.mock('@/app/api/_services/chat.service', () => ({ createSessionRow: vi.fn(), resolveAgentTarget: vi.fn(), getSessionEngineContext: vi.fn(), updateSessionStatus: vi.fn(), lastRunError: vi.fn(), listSessionRuns: vi.fn(), readUsageSeed: vi.fn() }))
vi.mock('@/lib/engine/client', async importOriginal => {
    const { EngineRequestError } = await importOriginal<typeof import('@/lib/engine/client')>()
    return { EngineRequestError, cancelRun: vi.fn(), deleteSession: vi.fn(), getSession: vi.fn(), getSessionMessagePage: vi.fn(), getSessionMessages: vi.fn(), listRuns: vi.fn(), listSessions: vi.fn(), listSkillProposals: vi.fn(), supportsSessionArchive: vi.fn() }
})
vi.mock('@/lib/chat/engine-history', () => ({ transformEngineMessages: vi.fn() }))

export const adminActor: Actor = { kind: 'user', userId: 'admin', workspaceId: 7, role: 'admin', boxScope: 'all' }
export const reached = (agent = { id: 'agent-1', workspace_id: 7, kind: 'coworker' as const, space_id: 'space-1', engine_agent_id: 'engine-agent' }) => ({ actor: adminActor, access: 'manage' as const, agent })

export function session(agentId: string, id: string, updatedAt: string, status = 'idle') {
    return { id, agent_id: agentId, title: `${id} title`, status, updated_at: updatedAt, created_at: updatedAt, engine_session_id: `engine-${id}`, source: 'dashboard', kind: 'thread' }
}

export type HistoryRow = ReturnType<typeof session> & Record<string, unknown>

// The history reads, routed by what they ask for: the newest threads, the General, the engine ids
// already mirrored, and the notifications of the waiting ones.
export function history({ threads = [], general = [], mirrored = [], notifications = [] }: { threads?: HistoryRow[]; general?: HistoryRow[]; mirrored?: string[]; notifications?: unknown[] }) {
    vi.mocked(selectMany).mockImplementation((async (_client: unknown, table: string, _columns: unknown, filters: Record<string, unknown>) => {
        if (table === 'notifications') return { data: notifications, error: null }
        if (filters.kind === 'general') return { data: general, error: null }
        if (filters.engine_session_id) return { data: mirrored.filter(id => (filters.engine_session_id as string[]).includes(id)).map(engine_session_id => ({ engine_session_id })), error: null }
        return { data: threads, error: null }
    }) as never)
}

export const historyCall = (match: (filters: Record<string, unknown>) => boolean) => vi.mocked(selectMany).mock.calls.find(call => call[1] === 'sessions' && match(call[3] as Record<string, unknown>))

export const minutesAgo = (minutes: number) => new Date(Date.parse('2026-11-23T12:00:00Z') - minutes * 60_000).toISOString()
