// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { WORKSPACE, admin, conn, item, managerOfA, resetVault, user } from './vault.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { EngineRequestError } from '@/lib/engine/client'
import { deleteVaultItem, detachVaultItem, getVaultItem, getVaultItemMcpStatuses, getVaultItemUsage, listVaultItems, patchVaultItem, putVaultItemHealth } from '@/lib/engine/vault-client'
import { ComposioApiError, getConnectedAccount } from '@/lib/composio/client'
import { dropMigrationCopy } from '@/lib/vault/copies'
import { alertLostVaultEntry, closeVaultAlert } from './vault-alert.service'
import { deleteVaultEntry, detachVaultEntry, listVault, markVaultEntryAuthorized, testVaultEntry, vaultEntryUsage } from './vault.service'

beforeEach(resetVault)

describe('sign-in', () => {
    it('leaves an entry signed out when its sign-in wrote no token', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(item({ tokens: [], oauth: { serverName: 'gmail', url: 'https://g.test' } }) as never)
        await markVaultEntryAuthorized('item-1', admin)
        expect(patchVaultItem).not.toHaveBeenCalled()
    })

    it('never turns a Composio or managed entry active on a say-so', async () => {
        for (const target of [{ composio: { toolkit: 'gmail', serverName: 'gmail' } }, { managed: { provider: 'typeform', serverName: 'typeform' } }]) {
            vi.mocked(getVaultItem).mockResolvedValueOnce(item({ status: 'needs_auth', tokens: [], ...target }) as never)
            await markVaultEntryAuthorized('item-1', admin)
        }
        expect(patchVaultItem).not.toHaveBeenCalled()
    })

    it('answers an unknown entry as gone when asked who uses it', async () => {
        vi.mocked(getVaultItem).mockRejectedValue(new EngineRequestError('404', 404))
        await expect(vaultEntryUsage('gone', admin)).rejects.toMatchObject({ code: 'vaultItemNotFound' })
    })

    it('lets a manager of a Box record a sign-in, never a member who manages nothing', async () => {
        await markVaultEntryAuthorized('item-1', managerOfA, { label: 'ops@acme.test' })
        expect(patchVaultItem).toHaveBeenLastCalledWith(conn, 'item-1', { status: 'active', label: 'ops@acme.test' })
        await expect(markVaultEntryAuthorized('item-1', user)).rejects.toMatchObject({ code: 'vaultManageOnly' })
    })

    it('names who would lose an entry, counting those the caller cannot see', async () => {
        vi.mocked(getVaultItemUsage).mockResolvedValue(['e-alice', 'e-carol'])
        expect(await vaultEntryUsage('item-1', managerOfA)).toEqual({ coworkers: [{ id: 'alice', engineAgentId: 'e-alice', name: 'Alice', spaceId: 'box-a' }], hidden: 1 })
    })
})

describe('an app the box moved into the Vault on its own', () => {
    it('shows under its catalog name, never its slug', async () => {
        vi.mocked(listVaultItems).mockResolvedValue([item({ slug: 'linear', name: 'linear' }), item({ id: 'item-2', slug: 'linear', name: 'Team Linear' })] as never)
        expect((await listVault(admin)).entries.map(entry => entry.name)).toEqual(['Linear', 'Team Linear'])
    })

    it('takes the copy left in a coworker folder with it, on a detach and on a delete', async () => {
        await detachVaultEntry('item-1', 'alice', admin)
        expect(dropMigrationCopy).toHaveBeenCalledWith(conn, 'e-alice', 'gmail', expect.objectContaining({ id: 'item-1' }))

        vi.mocked(dropMigrationCopy).mockClear()
        vi.mocked(deleteVaultItem).mockResolvedValue({ deleted: 'item-1', detached: ['e-alice', 'e-carol'] } as never)
        await deleteVaultEntry('item-1', admin)
        expect(vi.mocked(dropMigrationCopy).mock.calls.map(call => call[1])).toEqual(['e-alice', 'e-carol'])
    })

    it('leaves the copy of a coworker that still gets the entry through everyone', async () => {
        vi.mocked(detachVaultItem).mockResolvedValue({ id: 'item-1', sharedWithAll: true } as never)
        await detachVaultEntry('item-1', 'alice', admin)
        expect(dropMigrationCopy).not.toHaveBeenCalled()
    })
})

describe('testing a connection', () => {
    const NO_HEALTH = { signedInAt: null, testedAt: null, passedAt: null, toolCount: null, problem: null, host: null, lostAt: null }
    const mcp = (over: Record<string, unknown> = {}) => item({ kind: 'mcp', slug: null, name: 'Linear', tokens: [], mcpServers: [{ name: 'linear', url: 'https://mcp.linear.app/mcp', headers: {}, env: {}, args: [] }], ...over })

    beforeEach(() => {
        vi.mocked(putVaultItemHealth).mockImplementation(async (_conn, _id, findings) => ({ ...mcp(), health: { ...NO_HEALTH, ...findings, error: findings.error ?? undefined } }) as never)
    })

    it('records the tools a server lists and the host it answered from', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(mcp() as never)
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValue([{ name: 'linear', status: 'connected', transport: 'http', toolCount: 14 }] as never)
        const health = await testVaultEntry('item-1', admin)
        expect(health).toMatchObject({ toolCount: 14, host: 'mcp.linear.app', problem: null, testedAt: expect.any(String) })
        expect(health.passedAt).toBe(health.testedAt)
        expect(patchVaultItem).not.toHaveBeenCalled()
        expect(closeVaultAlert).toHaveBeenCalledWith(WORKSPACE, 'item-1')
        expect(alertLostVaultEntry).not.toHaveBeenCalled()
    })

    it('keeps the server\'s answer of a refusal and marks a connection that passed before as lost', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(mcp({ health: { ...NO_HEALTH, testedAt: '2026-12-01T10:00:00.000Z', passedAt: '2026-12-01T10:00:00.000Z', toolCount: 9 } }) as never)
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValue([{ name: 'linear', status: 'error', transport: 'http', toolCount: 0, error: 'HTTP 403 Forbidden' }] as never)
        await testVaultEntry('item-1', admin)
        expect(putVaultItemHealth).toHaveBeenCalledWith(conn, 'item-1', expect.objectContaining({ problem: 'forbidden', error: 'HTTP 403 Forbidden', lostAt: expect.any(String) }))
        expect(vi.mocked(putVaultItemHealth).mock.calls[0][2]).not.toHaveProperty('passedAt')
        expect(alertLostVaultEntry).toHaveBeenCalledWith(WORKSPACE, 'item-1')
    })

    it('neither dates again nor announces again a connection already lost', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(mcp({ status: 'needs_auth', health: { ...NO_HEALTH, testedAt: '2026-12-01T10:00:00.000Z', passedAt: '2026-12-01T10:00:00.000Z', toolCount: 9, lostAt: '2026-12-02T08:00:00.000Z' } }) as never)
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValue([{ name: 'linear', status: 'needs_auth', transport: 'http', toolCount: 0, error: 'HTTP 401' }] as never)
        await testVaultEntry('item-1', admin)
        expect(vi.mocked(putVaultItemHealth).mock.calls[0][2]).not.toHaveProperty('lostAt')
        expect(alertLostVaultEntry).not.toHaveBeenCalled()
    })

    it('takes a refusal after an outage as lost when the connection passed before it, never one that only passed before its last sign-in', async () => {
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValue([{ name: 'linear', status: 'error', transport: 'http', toolCount: 0, error: 'HTTP 401 Unauthorized' }] as never)
        vi.mocked(getVaultItem).mockResolvedValue(mcp({ health: { ...NO_HEALTH, testedAt: '2026-12-02T10:00:00.000Z', passedAt: '2026-12-01T10:00:00.000Z', toolCount: 9, problem: 'outage' } }) as never)
        await testVaultEntry('item-1', admin)
        expect(vi.mocked(putVaultItemHealth).mock.calls[0][2]).toMatchObject({ problem: 'rejected', lostAt: expect.any(String) })
        expect(alertLostVaultEntry).toHaveBeenCalledWith(WORKSPACE, 'item-1')

        vi.mocked(alertLostVaultEntry).mockClear()
        vi.mocked(getVaultItem).mockResolvedValue(mcp({ health: { ...NO_HEALTH, signedInAt: '2026-12-02T09:00:00.000Z', passedAt: '2026-12-01T10:00:00.000Z', toolCount: 9 } }) as never)
        await testVaultEntry('item-1', admin)
        expect(vi.mocked(putVaultItemHealth).mock.calls[1][2]).not.toHaveProperty('lostAt')
        expect(alertLostVaultEntry).not.toHaveBeenCalled()
    })

    it('never deletes nor empties the entry a test refuses', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(mcp() as never)
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValue([{ name: 'linear', status: 'needs_auth', transport: 'http', toolCount: 0, error: 'HTTP 401' }] as never)
        await testVaultEntry('item-1', admin)
        expect(deleteVaultItem).not.toHaveBeenCalled()
        expect(putVaultItemHealth).toHaveBeenCalledWith(conn, 'item-1', expect.objectContaining({ problem: 'rejected' }))
        expect(vi.mocked(putVaultItemHealth).mock.calls[0][2]).not.toHaveProperty('lostAt')
        expect(alertLostVaultEntry).not.toHaveBeenCalled()
    })

    it('tells an outage from a refusal, keeping what the server said', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(mcp() as never)
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValue([{ name: 'linear', status: 'error', transport: 'http', toolCount: 0, error: 'HTTP 503 Service Unavailable' }] as never)
        await testVaultEntry('item-1', admin)
        expect(putVaultItemHealth).toHaveBeenCalledWith(conn, 'item-1', expect.objectContaining({ problem: 'outage', error: 'HTTP 503 Service Unavailable' }))
    })

    it('asks Composio about the account, which its proxy never does, and signs out a revoked one', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(item({ slug: 'hubspot', name: 'HubSpot', composio: { toolkit: 'hubspot', serverName: 'hubspot', connectedAccountId: 'ca_1' }, mcpServers: [{ name: 'hubspot', url: 'https://hub.test/api/mcp/composio/hubspot', headers: {}, env: {}, args: [] }] }) as never)
        vi.mocked(getConnectedAccount).mockResolvedValue({ id: 'ca_1', userId: 'u', authConfigId: 'a', status: 'EXPIRED', toolkit: 'hubspot' })
        await testVaultEntry('item-1', admin)
        expect(getVaultItemMcpStatuses).not.toHaveBeenCalled()
        expect(patchVaultItem).toHaveBeenCalledWith(conn, 'item-1', { status: 'needs_auth' })
        expect(putVaultItemHealth).toHaveBeenCalledWith(conn, 'item-1', expect.objectContaining({ problem: 'rejected', error: 'Composio account EXPIRED', lostAt: expect.any(String) }))
        expect(alertLostVaultEntry).toHaveBeenCalledWith(WORKSPACE, 'item-1')
    })

    it('takes a Composio account it cannot find as signed out, and Composio down as an outage', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(item({ composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca_1' }, mcpServers: [{ name: 'gmail', url: 'https://hub.test/api/mcp/composio/gmail', headers: {}, env: {}, args: [] }] }) as never)
        vi.mocked(getConnectedAccount).mockRejectedValueOnce(new ComposioApiError(404, 'gone'))
        await testVaultEntry('item-1', admin)
        expect(vi.mocked(putVaultItemHealth).mock.calls[0][2]).toMatchObject({ problem: 'rejected' })
        vi.mocked(getConnectedAccount).mockRejectedValueOnce(new ComposioApiError(502, 'Composio GET failed (502)'))
        await testVaultEntry('item-1', admin)
        expect(vi.mocked(putVaultItemHealth).mock.calls[1][2]).toMatchObject({ problem: 'outage' })
    })

    it('refuses a secret and a server it would have to start', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(item({ kind: 'secret', mcpServers: [] }) as never)
        await expect(testVaultEntry('item-1', admin)).rejects.toMatchObject({ code: 'vaultTestNothingToDial' })
        vi.mocked(getVaultItem).mockResolvedValue(mcp({ mcpServers: [{ name: 'local', command: 'npx', headers: {}, env: {}, args: [] }] }) as never)
        await expect(testVaultEntry('item-1', admin)).rejects.toMatchObject({ code: 'vaultTestNothingToDial' })
    })

    it('says so on a box too old to dial an entry, and shows a result it could not keep', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(mcp() as never)
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValueOnce(null)
        await expect(testVaultEntry('item-1', admin)).rejects.toMatchObject({ code: 'vaultTestUnsupported' })
        vi.mocked(getVaultItemMcpStatuses).mockResolvedValueOnce([{ name: 'linear', status: 'connected', transport: 'http', toolCount: 3 }] as never)
        vi.mocked(putVaultItemHealth).mockResolvedValueOnce(null)
        expect(await testVaultEntry('item-1', admin)).toMatchObject({ toolCount: 3, problem: null })
    })

    it('is for whoever may change the entry', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(mcp({ agentIds: ['e-bob'] }) as never)
        await expect(testVaultEntry('item-1', user)).rejects.toMatchObject({ code: 'vaultAdminOnly' })
    })
})
