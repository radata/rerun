// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { admin, conn, item, managerOfA, resetVault } from './vault.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { supportsVaultRename } from '@/lib/engine/client'
import { getVaultItem, patchVaultItem } from '@/lib/engine/vault-client'
import { listVault, renameVaultEntry } from './vault.service'

beforeEach(resetVault)

describe('renaming an account', () => {
    it('writes the name apart from the label, trimmed, and gives the default back on an empty one', async () => {
        await renameVaultEntry('item-1', '  Personal  ', managerOfA)
        expect(patchVaultItem).toHaveBeenLastCalledWith(conn, 'item-1', { customLabel: 'Personal' })
        await renameVaultEntry('item-1', '   ', managerOfA)
        expect(patchVaultItem).toHaveBeenLastCalledWith(conn, 'item-1', { customLabel: null })
        await renameVaultEntry('item-1', null, managerOfA)
        expect(patchVaultItem).toHaveBeenLastCalledWith(conn, 'item-1', { customLabel: null })
    })

    it('follows who may change the item: an account shared with everyone is renamed by an admin only', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(item({ sharedWithAll: true, agentIds: [] }) as never)
        await expect(renameVaultEntry('item-1', 'Personal', managerOfA)).rejects.toMatchObject({ code: 'vaultAdminOnly' })
        await renameVaultEntry('item-1', 'Personal', admin)
        expect(patchVaultItem).toHaveBeenCalledTimes(1)
    })

    it('refuses on a box that would drop the name, and never renames a custom MCP server', async () => {
        vi.mocked(supportsVaultRename).mockResolvedValue(false)
        await expect(renameVaultEntry('item-1', 'Personal', admin)).rejects.toMatchObject({ code: 'vaultRenameUnsupported' })
        vi.mocked(supportsVaultRename).mockResolvedValue(true)
        vi.mocked(getVaultItem).mockResolvedValue(item({ kind: 'mcp', slug: null }) as never)
        await expect(renameVaultEntry('item-1', 'Docs', admin)).rejects.toThrow('account of an app or a secret')
        expect(patchVaultItem).not.toHaveBeenCalled()
    })

    it('refuses an account name longer than 60 characters before writing anything', async () => {
        await expect(renameVaultEntry('item-1', 'x'.repeat(61), admin)).rejects.toThrow('60')
        expect(patchVaultItem).not.toHaveBeenCalled()
    })

    it('tells the screen whether the box can rename', async () => {
        expect((await listVault(admin)).canRename).toBe(true)
        vi.mocked(supportsVaultRename).mockResolvedValue(false)
        expect((await listVault(admin)).canRename).toBe(false)
    })
})

describe('renaming a secret', () => {
    const secret = (over: Record<string, unknown> = {}) => item({ kind: 'secret', slug: null, name: 'Amazon seller A', envKeys: ['AMAZON_KEY'], ...over }) as never

    it('changes its name alone, trimmed, on any box: its values and its coworkers stay', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(secret())
        vi.mocked(supportsVaultRename).mockResolvedValue(false)
        await renameVaultEntry('item-1', '  Amazon seller B  ', managerOfA)
        expect(patchVaultItem).toHaveBeenCalledExactlyOnceWith(conn, 'item-1', { name: 'Amazon seller B' })
    })

    it('always keeps a name, of 120 characters at most', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(secret())
        await expect(renameVaultEntry('item-1', '   ', admin)).rejects.toThrow('needs a name')
        await expect(renameVaultEntry('item-1', null, admin)).rejects.toThrow('needs a name')
        await expect(renameVaultEntry('item-1', 'x'.repeat(121), admin)).rejects.toThrow('120')
        expect(patchVaultItem).not.toHaveBeenCalled()
    })

    it('follows who may change it: a secret shared with everyone is renamed by an admin only', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(secret({ sharedWithAll: true, agentIds: [] }))
        await expect(renameVaultEntry('item-1', 'Amazon seller B', managerOfA)).rejects.toMatchObject({ code: 'vaultAdminOnly' })
        await renameVaultEntry('item-1', 'Amazon seller B', admin)
        expect(patchVaultItem).toHaveBeenCalledTimes(1)
    })
})
