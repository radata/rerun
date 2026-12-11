import { vi } from 'vitest'

import type { Actor } from '@/app/api/_auth/access'
import { supportsForemanCoworker, supportsVault, supportsVaultInstance, supportsVaultRename } from '@/lib/engine/client'
import { getVaultItem, listVaultItems } from '@/lib/engine/vault-client'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase } from '@/test/supabase-fake'
import { findWorkspaceEngine } from './workspace-engine.service'

// What every test of vault.service stands on: the mocked engine, Vault client, Composio and audit, the
// actors of workspace 7, and a fake Supabase holding its coworkers, Boxes and grants. Imported before
// ./vault.service, so its mocks apply to it.

vi.mock('next/server', () => ({ after: (task: () => unknown) => void task() }))
vi.mock('./audit.service', () => ({ auditByOf: () => ({ kind: 'rerun' }), recordAudit: vi.fn(async () => {}) }))
vi.mock('./vault-alert.service', () => ({ alertLostVaultEntry: vi.fn(async () => {}), closeVaultAlert: vi.fn(async () => {}) }))
vi.mock('@/lib/vault/copies', () => ({ dropMigrationCopy: vi.fn(async () => {}) }))
vi.mock('@/lib/vault/composio', () => ({ revokeVaultComposioAccount: vi.fn(async () => {}) }))
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('./workspace-engine.service', async () => ({ findWorkspaceEngine: vi.fn(), ...(await import('@/app/api/_services/no-engine-error')) }))
vi.mock('@/lib/engine/client', async importOriginal => ({ EngineRequestError: (await importOriginal<typeof import('@/lib/engine/client')>()).EngineRequestError, supportsVault: vi.fn(), supportsVaultRename: vi.fn(), supportsVaultInstance: vi.fn(), supportsForemanCoworker: vi.fn(async () => false) }))
vi.mock('@/lib/engine/vault-client', () => ({
    listVaultItems: vi.fn(),
    getVaultItem: vi.fn(),
    attachVaultItem: vi.fn(async () => ({ id: 'item-1' })),
    detachVaultItem: vi.fn(async () => ({ id: 'item-1' })),
    patchVaultItem: vi.fn(async () => ({ id: 'item-1' })),
    deleteVaultItem: vi.fn(),
    getVaultItemUsage: vi.fn(),
    instanceVaultItem: vi.fn(),
    getVaultItemMcpStatuses: vi.fn(),
    putVaultItemHealth: vi.fn(),
}))
vi.mock('@/lib/composio/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/composio/client')>()), getConnectedAccount: vi.fn(), composioConfigured: () => false }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: async () => ({ organizationId: null, name: 'Rerun' }) }))
vi.mock('./services.service', () => ({ loadManifest: vi.fn() }))

export const WORKSPACE = 7
export const conn = { baseUrl: 'https://engine.test', apiKey: null }
export const admin: Actor = { kind: 'user', userId: 'admin-1', workspaceId: WORKSPACE, role: 'admin', boxScope: 'all' }
// Manages Box A, uses Box B through the workspace-wide scope.
export const managerOfA: Actor = { kind: 'user', userId: 'manager-a', workspaceId: WORKSPACE, role: 'member', boxScope: 'all' }
// Reaches Box B only through a `use` grant, manages nothing.
export const user: Actor = { kind: 'user', userId: 'user-1', workspaceId: WORKSPACE, role: 'member', boxScope: 'none' as never }
export const workspace: Actor = { kind: 'workspace', workspaceId: WORKSPACE }

export const AGENTS = [
    { id: 'alice', engine_agent_id: 'e-alice', name: 'Alice', space_id: 'box-a' },
    { id: 'bob', engine_agent_id: 'e-bob', name: 'Bob', space_id: 'box-b' },
    { id: 'carol', engine_agent_id: 'e-carol', name: 'Carol', space_id: 'box-private' },
    { id: 'draft', engine_agent_id: null, name: 'Draft', space_id: 'box-a' },
]
const SPACES = [
    { id: 'box-a', workspace_id: WORKSPACE, visibility: 'workspace' },
    { id: 'box-b', workspace_id: WORKSPACE, visibility: 'workspace' },
    { id: 'box-private', workspace_id: WORKSPACE, visibility: 'restricted' },
]
const GRANTS: Record<string, Array<{ space_id: string; access: string }>> = {
    'manager-a': [{ space_id: 'box-a', access: 'manage' }],
    'user-1': [{ space_id: 'box-b', access: 'use' }],
}

function filterValue(calls: readonly { method: string; args: unknown[] }[], column: string): unknown {
    return calls.find(call => call.method === 'eq' && call.args[0] === column)?.args[1]
}

export const item = (over: Record<string, unknown> = {}) => ({
    id: 'item-1',
    kind: 'service',
    slug: 'gmail',
    name: 'Gmail',
    status: 'active',
    config: {},
    mcpServers: [],
    skills: [],
    agentIds: ['e-alice'],
    sharedWithAll: false,
    createdBy: null,
    createdAt: '',
    updatedAt: '',
    envKeys: [],
    tokens: ['gmail'],
    ...over,
})

export function resetVault() {
    vi.clearAllMocks()
    vi.mocked(findWorkspaceEngine).mockResolvedValue({ instanceId: 'i', conn, managed: true })
    vi.mocked(supportsVault).mockResolvedValue(true)
    vi.mocked(supportsVaultRename).mockResolvedValue(true)
    vi.mocked(supportsVaultInstance).mockResolvedValue(true)
    vi.mocked(supportsForemanCoworker).mockResolvedValue(false)
    vi.mocked(getVaultItem).mockResolvedValue(item() as never)
    vi.mocked(listVaultItems).mockResolvedValue([item(), item({ id: 'item-2', agentIds: ['e-alice', 'e-carol'] }), item({ id: 'item-3', sharedWithAll: true, agentIds: [] })] as never)
    vi.mocked(createServiceRoleClient).mockReturnValue(
        fakeSupabase((table, calls) => {
            if (table === 'agents') {
                const id = filterValue(calls, 'id')
                if (filterValue(calls, 'kind') === 'foreman') return { data: { id: 'cos-1' } }
                if (id === 'cos-1') return { data: { id: 'cos-1', workspace_id: WORKSPACE, kind: 'foreman', space_id: null, engine_agent_id: 'foreman' } }
                if (id) {
                    const row = AGENTS.find(agent => agent.id === id)
                    return { data: row ? { workspace_id: WORKSPACE, space_id: row.space_id, engine_agent_id: row.engine_agent_id } : null }
                }
                return { data: AGENTS }
            }
            if (table === 'spaces' && filterValue(calls, 'id')) return { data: SPACES.find(space => space.id === filterValue(calls, 'id')) ?? null }
            if (table === 'spaces') return { data: SPACES }
            if (table === 'services') return { data: [{ slug: 'linear', name: 'Linear' }] }
            if (table === 'space_members') {
                const userId = filterValue(calls, 'user_id') as string
                const spaceId = filterValue(calls, 'space_id') as string | undefined
                const grants = GRANTS[userId] ?? []
                return spaceId ? { data: grants.find(g => g.space_id === spaceId) ?? null } : { data: grants }
            }
            return undefined
        }).client,
    )
}
