import { vi } from 'vitest'

import type { FakeSupabase } from '@/test/supabase-fake'

// What every test of the board store stands on: the mocked actions, toasts and analytics, a fake Supabase,
// and a few fixtures. Imported before ../board.store, so its mocks apply to it.

const actions = vi.hoisted(() => ({
    createAgentWithSetupAction: vi.fn(),
    installTemplateAction: vi.fn(),
    installSharedAgentAction: vi.fn(),
    duplicateAgentAction: vi.fn(),
    deleteAgentAction: vi.fn(),
    startKickoffAction: vi.fn(),
}))

vi.mock('@/app/api/_actions/agent.actions', () => ({ deleteAgentAction: actions.deleteAgentAction, duplicateAgentAction: actions.duplicateAgentAction, moveAgentAction: vi.fn(), renameAgentAction: vi.fn() }))
vi.mock('@/app/api/_actions/chat.actions', () => ({ startKickoffAction: actions.startKickoffAction }))
vi.mock('@/app/api/_actions/services.actions', () => ({ createAgentWithSetupAction: actions.createAgentWithSetupAction }))
vi.mock('@/app/api/_actions/session.actions', () => ({ fetchSessionActiveRun: vi.fn() }))
vi.mock('@/app/api/_actions/space.actions', () => ({ claimSpaceAction: vi.fn(), deleteSpaceAction: vi.fn(), renameSpaceAction: vi.fn() }))
vi.mock('@/app/api/_actions/agent-share.actions', () => ({ installSharedAgentAction: actions.installSharedAgentAction }))
vi.mock('@/app/api/_actions/template.actions', () => ({ installTemplateAction: actions.installTemplateAction }))
vi.mock('@/lib/confetti', () => ({ fireRerunConfetti: vi.fn() }))
vi.mock('@/lib/templates/install-feedback', () => ({ reportDuplicate: vi.fn(), reportInstall: vi.fn(), reportShareInstall: vi.fn() }))
vi.mock('@rerun/analytics/client', () => ({ track: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() } }))
// The store builds its client once, at import: the fake lives here so a test can read its writes
// and make a table refuse them.
const db = vi.hoisted(() => ({ fake: undefined as unknown as FakeSupabase, refusing: new Set<string>(), rows: {} as Record<string, unknown[]>, onRead: null as ((table: string) => void) | null }))
vi.mock('@/supabase/client', async () => {
    const { fakeSupabase } = await import('@/test/supabase-fake')
    db.fake = fakeSupabase(table => {
        if (db.refusing.has(table)) return { error: { message: 'refused' } }
        db.onRead?.(table)
        return db.rows[table] ? { data: db.rows[table] } : undefined
    })
    return { createClient: () => db.fake.client }
})

import type { BoxViewer } from '@/lib/board/box-access'
import type { IsoAgent, SpacePublic } from '@/lib/board/types'
import { useBoardStore } from '../board.store'

export { actions, db }

const INITIAL = useBoardStore.getState()

export const ADMIN: BoxViewer = { userId: 'admin', role: 'admin', boxScope: 'all' }
export const MEMBER: BoxViewer = { userId: 'member', role: 'member', boxScope: 'all' }

export const space = (id: string, colStart: number, colEnd: number): SpacePublic => ({ id, workspace_id: 7, name: id, col_start: colStart, row_start: 0, col_end: colEnd, row_end: 9, created_at: '' })

export const agent = (id: string, spaceId: string, col: number, row: number): IsoAgent => ({ id, name: id, handle: null, description: null, templateId: null, status: 'idle', position: { col, row }, workspaceId: 7, spaceId, disabledAt: null, disabledReason: null })

export function resetBoard() {
    vi.clearAllMocks()
    useBoardStore.setState(INITIAL, true)
    db.refusing.clear()
    db.rows = {}
    db.onRead = null
    db.fake.calls.length = 0
    db.fake.chains.length = 0
}

export function beginTemplate(agentNames = ['Scout', 'Writer', 'Closer']) {
    useBoardStore.getState().beginTemplatePlacement({ slug: 'crm-kit', title: 'CRM kit', agentNames })
}
