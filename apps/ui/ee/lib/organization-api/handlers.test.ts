import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AGENCY_HOME, CLIENT, memberRow, NORDLYS, organizationContext, organizationTables, organizationWorld, RIVAL_WORKSPACE, workspaceRow, type OrganizationWorld } from '@/ee/test/organization-world'
import type { OrganizationApi, OrganizationOperationName } from '@rerun/contracts'
import type { z } from 'zod'
import type { OrganizationApiCall } from './handlers'
import { withServiceRole } from '@/test/service-role'

const mocks = vi.hoisted(() => ({ applyMachineSize: vi.fn<(workspaceId: number) => Promise<void>>(async () => {}), startSetup: vi.fn(async () => {}), recordAudit: vi.fn(async () => {}), auditCalls: [] as unknown[] }))
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/supabase/session/getServerSession', () => ({ getSessionIdentity: vi.fn(), getSessionWorkspace: vi.fn() }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))
vi.mock('@rerun/cloud/organizations.server', () => ({
    organizationBrandOfWorkspace: async () => null,
    archiveOrganizationMachine: vi.fn(async () => {}),
    restoreOrganizationMachine: vi.fn(async () => {}),
    restartOrganizationMachine: vi.fn(async () => {}),
    readOrganizationMachine: async () => null,
    readOrganizationMachines: async () => new Map(),
}))
vi.mock('@rerun/cloud/engines', async importOriginal => ({ ...(await importOriginal<object>()), readMachine: async () => null, readMachineSaturation: async () => null, applyMachineSize: mocks.applyMachineSize }))
vi.mock('@rerun/cloud/account', () => ({ destroyWorkspaceMachine: vi.fn(async () => {}), subscriptionStillCharges: async () => false }))
vi.mock('@rerun/cloud/illustrations', () => ({ ILLUSTRATION_ENTRIES: [] }))
vi.mock('@rerun/cloud/email', () => ({ EMAIL_DELIVERY: true, sendWorkspaceInviteEmail: vi.fn(async () => ({ ok: true, id: null })), BANNER_WARM_BACKGROUND_MS: 0, emailBoardBanner: vi.fn(async () => 'https://app.test/og') }))
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))
vi.mock('next/server', () => ({ after: (task: () => unknown) => void task() }))
vi.mock('@/app/api/_services/remote-computers.service', () => ({ revokeMemberComputers: vi.fn(async () => {}) }))
vi.mock('@/lib/workspace/read-logo', () => ({ readWorkspaceLogo: async () => ({ ok: true }) }))
vi.mock('@/lib/apps/lifecycle', () => ({ syncWorkspaceAppsSafely: vi.fn(async () => {}) }))
vi.mock('@/ee/lib/billing/stop-billing', () => ({ stopBilling: async () => null }))
vi.mock('@/trigger/sync-agent-activation', () => ({ requestAgentActivationSync: vi.fn(async () => {}) }))
vi.mock('@/app/api/_services/mcp-account.service', () => ({ dispatchAccountTool: vi.fn() }))
vi.mock('./setup', async importOriginal => ({ ...(await importOriginal<object>()), startWorkspaceSetup: mocks.startSetup }))
vi.mock('@/app/api/_services/audit.service', () => ({
    recordAudit: mocks.recordAudit,
    withAuditCall: (call: unknown, run: () => Promise<unknown>) => {
        mocks.auditCalls.push(call)
        return run()
    },
}))

const { runOrganizationOperation } = await import('./dispatch')

let world: OrganizationWorld

function open(overrides: Parameters<typeof organizationWorld>[0] = {}) {
    world = organizationWorld(overrides)
    withServiceRole(world)
}

const call = (): OrganizationApiCall => ({ ctx: organizationContext(world), key: { id: 'key-1', access: 'write' } })
type Answer<N extends OrganizationOperationName> = OrganizationApi[N]['response'] extends z.ZodType ? z.output<OrganizationApi[N]['response']> : undefined
const run = <N extends OrganizationOperationName>(name: N, parts: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown } = {}) =>
    runOrganizationOperation(call(), name, { params: {}, query: {}, body: undefined, ...parts }) as Promise<Answer<N>>

beforeEach(() => {
    vi.clearAllMocks()
    mocks.auditCalls.length = 0
    open()
})

describe('createWorkspace', () => {
    const body = { name: 'Globex', externalId: 'crm-42', members: [{ email: 'hank@globex.test', role: 'admin', notify: false }], boxes: [{ name: 'Sales' }], coworkers: [{ name: 'Ada', box: 'Sales' }] }

    it('answers the workspace, the link of each invitation, and starts its Boxes and coworkers', async () => {
        const created = await run('createWorkspace', { body })
        expect(created).toMatchObject({ replayed: false, creditMoved: true, workspace: { name: 'Globex', externalId: 'crm-42', status: 'active', machine: 'none', locale: 'en' } })
        expect(created.members).toEqual([{ email: 'hank@globex.test', inviteUrl: expect.stringContaining('/invite/') }])
        expect(mocks.startSetup).toHaveBeenCalledExactlyOnceWith(expect.anything(), created.workspace.id, { boxes: [{ name: 'Sales' }], coworkers: [{ name: 'Ada', box: 'Sales' }], templates: [] })
    })

    it('answers the same workspace again for the same external id, without inviting or setting up twice', async () => {
        const first = await run('createWorkspace', { body })
        const again = await run('createWorkspace', { body })
        expect(again).toMatchObject({ replayed: true, members: [], workspace: { id: first.workspace.id } })
        expect(mocks.startSetup).toHaveBeenCalledTimes(1)
        expect(world.rows('workspace_invitations')).toHaveLength(1)
        expect(world.rows('workspaces').filter(row => row.external_id === 'crm-42')).toHaveLength(1)
    })

    it('starts nothing in the background for a workspace without Boxes nor coworkers', async () => {
        await run('createWorkspace', { body: { name: 'Globex' } })
        expect(mocks.startSetup).not.toHaveBeenCalled()
    })

    // A refusal after the creation would leave a workspace made, and its retry `replayed` without them.
    it('refuses models outside the catalogue before making anything', async () => {
        await expect(run('createWorkspace', { body: { name: 'Globex', models: { allowed: ['gone'], defaultModel: null, monthlyCapUsd: null } } })).rejects.toMatchObject({ code: 'workspaceModelsNoneAllowed' })
        expect(world.rows('workspaces').filter(row => row.name === 'Globex')).toHaveLength(0)
    })

    it('says when the starting credit could not move', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        await expect(run('createWorkspace', { body: { name: 'Globex', credits: 50 } })).resolves.toMatchObject({ creditMoved: false })
    })
})

describe('listWorkspaces', () => {
    beforeEach(() => open({ workspaces: [workspaceRow(AGENCY_HOME, { organization_id: null }), workspaceRow(CLIENT), workspaceRow(21, { external_id: 'crm-21' }), workspaceRow(22, { organization_archived_at: '2026-11-20T00:00:00.000Z' }), workspaceRow(RIVAL_WORKSPACE, { organization_id: '00000000-0000-4000-8000-0000000e0002' })] }))

    it('lists the workspaces of the organization a page at a time, oldest first', async () => {
        const first = await run('listWorkspaces', { query: { limit: '2' } })
        expect(first.data.map(workspace => workspace.id)).toEqual([CLIENT, 21])
        expect(first.nextCursor).toBe('21')
        const second = await run('listWorkspaces', { query: { limit: '2', cursor: first.nextCursor } })
        expect(second.data.map(workspace => workspace.id)).toEqual([22])
        expect(second.nextCursor).toBeNull()
    })

    it('ends on a page that holds exactly the rest', async () => {
        await expect(run('listWorkspaces', { query: { limit: '3' } })).resolves.toMatchObject({ nextCursor: null })
    })

    it('finds a client by its external id, or the workspaces of a status', async () => {
        expect((await run('listWorkspaces', { query: { externalId: 'crm-21' } })).data.map(workspace => workspace.id)).toEqual([21])
        expect((await run('listWorkspaces', { query: { status: 'archived' } })).data.map(workspace => workspace.id)).toEqual([22])
    })

    it('refuses a cursor it did not give', async () => {
        await expect(run('listWorkspaces', { query: { cursor: String(RIVAL_WORKSPACE) } })).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
        await expect(run('listWorkspaces', { query: { cursor: 'abc' } })).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    })
})

describe('updateOrganizationBrand', () => {
    it('changes only the fields sent, clears the ones sent as null, and answers the organization as it is now', async () => {
        world.rows('organizations')[0].docs_url = 'https://docs.nordlys.test'
        const view = await run('updateOrganizationBrand', { body: { color: '#112233', supportEmail: null } })
        expect(view.brand).toEqual({ name: 'Nordlys', color: '#112233', iconUrl: 'https://cdn.test/nordlys.webp', supportEmail: null, docsUrl: 'https://docs.nordlys.test', termsUrl: null, privacyUrl: null, billingUrl: null, theme: null })
        expect(world.rows('organizations').find(row => row.id === NORDLYS)).toMatchObject({ color: '#112233', support_email: null, docs_url: 'https://docs.nordlys.test', name: 'Nordlys' })
    })
})

describe('updateWorkspaceMember', () => {
    const CLIENT_MEMBER = '00000000-0000-4000-8000-0000000a0099'
    const memberOf = () => world.rows('workspace_members').find(row => row.user_id === CLIENT_MEMBER)

    beforeEach(() => open({ workspace_members: [...(organizationTables().workspace_members ?? []), memberRow(CLIENT_MEMBER, CLIENT, { role: 'member' })] }))

    it('narrows a member to some Boxes as it makes them a member', async () => {
        await run('updateWorkspaceMember', { params: { workspaceId: String(CLIENT), userId: CLIENT_MEMBER }, body: { role: 'member', boxScope: 'assigned' } })
        expect(memberOf()).toMatchObject({ role: 'member', box_scope: 'assigned' })
    })

    it("logs the Box scope it changes in the client's audit log, signed by the organization, through the API", async () => {
        await run('updateWorkspaceMember', { params: { workspaceId: String(CLIENT), userId: CLIENT_MEMBER }, body: { boxScope: 'assigned' } })
        expect(mocks.auditCalls).toEqual([{ source: 'api', by: { kind: 'organization' } }])
        await vi.waitFor(() => expect(mocks.recordAudit).toHaveBeenCalledExactlyOnceWith(CLIENT, { kind: 'organization' }, expect.objectContaining({ action: 'boxAccessChanged', before: 'Every Box', after: 'Assigned Boxes' })))
    })

    it('refuses an admin limited to some Boxes without writing the role', async () => {
        await expect(run('updateWorkspaceMember', { params: { workspaceId: String(CLIENT), userId: CLIENT_MEMBER }, body: { role: 'admin', boxScope: 'assigned' } })).rejects.toMatchObject({ code: 'adminsReachEveryBox' })
        expect(memberOf()).toMatchObject({ role: 'member', box_scope: 'all' })
    })
})

describe('resizeWorkspace', () => {
    it('writes the size, resizes the machine and answers the workspace at its new size', async () => {
        await expect(run('resizeWorkspace', { params: { workspaceId: String(CLIENT) }, body: { size: 'large' } })).resolves.toMatchObject({ id: CLIENT, machineSize: 'large' })
        expect(mocks.applyMachineSize).toHaveBeenCalledExactlyOnceWith(CLIENT)
    })

    it('is for the keys of an owner', async () => {
        const admin: OrganizationApiCall = { ctx: organizationContext(world, { role: 'admin' }), key: { id: 'key-1', access: 'write' } }
        await expect(runOrganizationOperation(admin, 'resizeWorkspace', { params: { workspaceId: String(CLIENT) }, query: {}, body: { size: 'large' } })).rejects.toMatchObject({ code: 'forbidden' })
        expect(mocks.applyMachineSize).not.toHaveBeenCalled()
    })

    it('refuses a size it does not sell', async () => {
        await expect(run('resizeWorkspace', { params: { workspaceId: String(CLIENT) }, body: { size: 'huge' } })).rejects.toBeInstanceOf(Error)
        expect(mocks.applyMachineSize).not.toHaveBeenCalled()
    })
})

describe('getWorkspace', () => {
    it('reads a workspace of the organization, and none of another', async () => {
        await expect(run('getWorkspace', { params: { workspaceId: String(CLIENT) } })).resolves.toMatchObject({ id: CLIENT, name: 'Acme', setup: null })
        await expect(run('getWorkspace', { params: { workspaceId: String(RIVAL_WORKSPACE) } })).rejects.toMatchObject({ code: 'workspaceNotFound' })
    })

    it('reads as failed a setup nothing has written to for longer than its task lasts', async () => {
        const steps = [{ name: 'boxes', status: 'ready' }, { name: 'coworker:1:Ada', status: 'running' }]
        open({ workspaces: [workspaceRow(CLIENT, { organization_setup: { status: 'running', steps, updatedAt: new Date(Date.now() - 61 * 60_000).toISOString() } })] })
        await expect(run('getWorkspace', { params: { workspaceId: String(CLIENT) } })).resolves.toMatchObject({
            setup: { status: 'failed', steps: [{ name: 'boxes', status: 'ready' }, { name: 'coworker:1:Ada', status: 'failed', error: expect.stringContaining('stopped') }] },
        })
        expect(world.rows('workspaces')[0].organization_setup).toMatchObject({ status: 'running' })

        open({ workspaces: [workspaceRow(CLIENT, { organization_setup: { status: 'running', steps, updatedAt: new Date(Date.now() - 5 * 60_000).toISOString() } })] })
        await expect(run('getWorkspace', { params: { workspaceId: String(CLIENT) } })).resolves.toMatchObject({ setup: { status: 'running', steps } })
    })
})
