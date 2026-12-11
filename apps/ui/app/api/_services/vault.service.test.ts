// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { AGENTS, WORKSPACE, admin, conn, item, managerOfA, resetVault, user, workspace } from './vault.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { EngineRequestError, supportsForemanCoworker, supportsVault } from '@/lib/engine/client'
import { attachVaultItem, deleteVaultItem, getVaultItem, listVaultItems, patchVaultItem } from '@/lib/engine/vault-client'
import { recordAudit } from './audit.service'
import { revokeVaultComposioAccount } from '@/lib/vault/composio'
import { VaultUnavailableError, attachVaultEntry, canChangeItem, coworkerVault, deleteVaultEntry, listVault, shareVaultEntry } from './vault.service'

beforeEach(resetVault)

describe('the Vault of a box', () => {
    it('is out of reach on a box whose engine keeps none', async () => {
        vi.mocked(supportsVault).mockResolvedValue(false)
        await expect(listVault(admin)).rejects.toBeInstanceOf(VaultUnavailableError)
    })
})

describe('listing', () => {
    it('shows every entry to any member, naming only the coworkers they can see', async () => {
        const listing = await listVault(user)
        expect(listing.entries.map(e => e.id)).toEqual(['item-1', 'item-2', 'item-3'])
        expect(listing.entries[1].coworkers).toEqual([])
        expect(listing.entries[1].hiddenCoworkers).toBe(2)
        expect(listing.coworkers.map(c => [c.id, c.canManage])).toEqual([['bob', false]])
        expect(listing.canAdd).toBe(false)
        expect(listing.isAdmin).toBe(false)
    })

    it('lets a manager of one Box add, and attach to the coworkers of that Box only', async () => {
        const listing = await listVault(managerOfA)
        expect(listing.canAdd).toBe(true)
        expect(listing.coworkers.map(c => [c.id, c.canManage])).toEqual([
            ['alice', true],
            ['bob', false],
        ])
        expect(listing.entries.map(e => e.canChange)).toEqual([true, false, false])
    })

    it('gives an admin every coworker and every right', async () => {
        const listing = await listVault(admin)
        expect(listing.coworkers.map(c => c.id)).toEqual(['alice', 'bob', 'carol'])
        expect(listing.entries.every(e => e.canChange)).toBe(true)
        expect(listing.isAdmin).toBe(true)
    })
})

describe('the foreman in the Vault', () => {
    beforeEach(() => {
        vi.mocked(supportsForemanCoworker).mockResolvedValue(true)
        vi.mocked(attachVaultItem).mockReset().mockResolvedValue(item({ agentIds: ['foreman'] }) as never)
    })

    it('is listed first for an admin, who may attach to it', async () => {
        const listing = await listVault(admin)
        expect(listing.coworkers.map(c => [c.id, c.name, c.canManage])[0]).toEqual(['foreman', 'Chief of Staff', true])
        await attachVaultEntry('item-1', 'foreman', admin)
        expect(attachVaultItem).toHaveBeenCalledWith(conn, 'item-1', 'foreman')
    })

    it('sits in no Box, so nobody but an admin sees it or attaches to it', async () => {
        expect((await listVault(managerOfA)).coworkers.map(c => c.id)).not.toContain('foreman')
        await expect(attachVaultEntry('item-1', 'foreman', managerOfA)).rejects.toMatchObject({ code: 'vaultCoworkerNotFound', params: { id: 'foreman' } })
        expect(attachVaultItem).not.toHaveBeenCalled()
    })

    it('is counted, not named, on an entry it holds for a member who cannot see it', async () => {
        vi.mocked(listVaultItems).mockResolvedValue([item({ agentIds: ['foreman'] })] as never)
        const [entry] = (await listVault(user)).entries
        expect(entry.coworkers).toEqual([])
        expect(entry.hiddenCoworkers).toBe(1)
    })

    it('is not there on a box whose foreman keeps nothing of its own', async () => {
        vi.mocked(supportsForemanCoworker).mockResolvedValue(false)
        expect((await listVault(admin)).coworkers.map(c => c.id)).toEqual(['alice', 'bob', 'carol'])
        await expect(attachVaultEntry('item-1', 'foreman', admin)).rejects.toMatchObject({ code: 'vaultCoworkerNotFound', params: { id: 'foreman' } })
    })
})

describe('admin-only changes', () => {
    it('shares with everyone, deletes, for an admin only', async () => {
        await expect(shareVaultEntry('item-1', true, managerOfA)).rejects.toMatchObject({ code: 'vaultAdminOnly' })
        await expect(deleteVaultEntry('item-1', managerOfA)).rejects.toMatchObject({ code: 'vaultAdminOnly' })
        expect(patchVaultItem).not.toHaveBeenCalled()
        expect(deleteVaultItem).not.toHaveBeenCalled()

        vi.mocked(deleteVaultItem).mockResolvedValue({ deleted: 'item-1', detached: ['e-alice', 'e-gone'] })
        expect(await deleteVaultEntry('item-1', admin)).toEqual({ detached: [{ id: 'alice', engineAgentId: 'e-alice', name: 'Alice', spaceId: 'box-a' }] })
        expect(recordAudit).toHaveBeenCalledWith(WORKSPACE, expect.anything(), expect.objectContaining({ action: 'vaultAppRemoved', target: 'Gmail', before: 'Alice' }))
        await shareVaultEntry('item-1', true, admin)
        expect(patchVaultItem).toHaveBeenCalledWith(conn, 'item-1', { sharedWithAll: true })
    })

    it('revokes the Composio account of an entry it deletes, and deletes it even when Composio does not answer', async () => {
        const connected = item({ composio: { toolkit: 'gmail', serverName: 'gmail', connectedAccountId: 'ca-1' } })
        vi.mocked(getVaultItem).mockResolvedValue(connected as never)
        vi.mocked(deleteVaultItem).mockResolvedValue({ deleted: 'item-1', detached: [] })
        await deleteVaultEntry('item-1', admin)
        expect(revokeVaultComposioAccount).toHaveBeenCalledWith(WORKSPACE, connected)

        vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.mocked(revokeVaultComposioAccount).mockRejectedValueOnce(new Error('Composio is down'))
        expect(await deleteVaultEntry('item-1', admin)).toEqual({ detached: [] })
        expect(deleteVaultItem).toHaveBeenCalledTimes(2)
    })

    it('never sends a paid app to everyone', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(item({ app: { appSlug: 'linkedin', serverName: 'linkedin' } }) as never)
        await expect(shareVaultEntry('item-1', true, admin)).rejects.toMatchObject({ code: 'vaultPaidAppEveryone' })
    })

})

describe('who may change an item', () => {
    const ctx = { byEngineId: new Map(AGENTS.filter(a => a.engine_agent_id).map(a => [a.engine_agent_id as string, { id: a.id, engineAgentId: a.engine_agent_id as string, name: a.name, spaceId: a.space_id }])) }

    it('lets the engine change only an item the calling coworker alone holds', async () => {
        expect(await canChangeItem(workspace, item({ agentIds: ['e-alice'] }) as never, ctx, 'e-alice')).toBe(true)
        expect(await canChangeItem(workspace, item({ agentIds: ['e-alice', 'e-bob'] }) as never, ctx, 'e-alice')).toBe(false)
        expect(await canChangeItem(workspace, item({ sharedWithAll: true, agentIds: [] }) as never, ctx, 'e-alice')).toBe(false)
    })

    it('keeps an item shared with everyone for admins', async () => {
        expect(await canChangeItem(managerOfA, item({ sharedWithAll: true, agentIds: [] }) as never, ctx)).toBe(false)
        expect(await canChangeItem(admin, item({ sharedWithAll: true, agentIds: [] }) as never, ctx)).toBe(true)
    })
})

describe('an entry no coworker holds yet', () => {
    const ctx = { byEngineId: new Map() }
    const orphan = item({ agentIds: [] }) as never

    it('is changed by whoever may add to the Vault, never by a member who manages nothing, nor by the engine', async () => {
        expect(await canChangeItem(managerOfA, orphan, ctx)).toBe(true)
        expect(await canChangeItem(user, orphan, ctx)).toBe(false)
        expect(await canChangeItem(workspace, orphan, ctx, 'e-alice')).toBe(false)
    })
})

describe('conflicts the hub cannot name', () => {
    it('says every coworker for two entries shared with everyone, and a coworker for one it does not know', async () => {
        const conflict = (agentId: string) => new EngineRequestError(`409 ${JSON.stringify({ error: 'x', conflicts: [{ agentId, itemId: 'i', kind: 'env', name: 'K' }] })}`, 409)
        vi.mocked(attachVaultItem).mockRejectedValueOnce(conflict('*'))
        await expect(attachVaultEntry('item-1', 'alice', admin)).rejects.toMatchObject({ code: 'vaultConflictEveryone', params: { name: 'K' } })
        vi.mocked(attachVaultItem).mockRejectedValueOnce(conflict('e-ghost'))
        await expect(attachVaultEntry('item-1', 'alice', admin)).rejects.toMatchObject({ code: 'vaultConflictSomeone', params: { name: 'K' } })
    })
})

describe("a coworker's side of the Vault", () => {
    it('lists its custom servers and secrets, and what it could be given, saying whether the caller may', async () => {
        vi.mocked(listVaultItems).mockResolvedValue([
            item({ id: 'app', kind: 'service', agentIds: ['e-alice'] }),
            item({ id: 'secret', kind: 'secret', slug: null, agentIds: ['e-alice'] }),
            item({ id: 'everyone', kind: 'mcp', slug: null, sharedWithAll: true, agentIds: [] }),
            item({ id: 'other', kind: 'secret', slug: null, agentIds: ['e-bob'] }),
        ] as never)
        const forManager = await coworkerVault('alice', managerOfA)
        expect(forManager?.attached.map(i => i.id)).toEqual(['secret', 'everyone'])
        expect(forManager?.available.map(i => i.id)).toEqual(['other'])
        expect(forManager?.canAttach).toBe(true)
        expect((await coworkerVault('bob', managerOfA))?.canAttach).toBe(false)
    })

    it("shows the Chief of Staff's side to every member, and lets only an admin attach to it", async () => {
        vi.mocked(listVaultItems).mockResolvedValue([item({ id: 'mine', kind: 'secret', slug: null, agentIds: ['foreman'] }), item({ id: 'other', kind: 'secret', slug: null, agentIds: ['e-bob'] })] as never)
        const forAdmin = await coworkerVault('foreman', admin)
        expect(forAdmin?.attached.map(i => i.id)).toEqual(['mine'])
        expect(forAdmin?.available.map(i => i.id)).toEqual(['other'])
        expect(forAdmin?.canAttach).toBe(true)
        expect((await coworkerVault('foreman', managerOfA))?.canAttach).toBe(false)
    })

    it('says nothing on a box without a Vault, and hides a coworker the caller cannot see', async () => {
        vi.mocked(supportsVault).mockResolvedValue(false)
        expect(await coworkerVault('alice', admin)).toBeNull()
        await expect(coworkerVault('carol', user)).rejects.toMatchObject({ code: 'coworkerNotFound' })
    })
})
