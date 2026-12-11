// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { WORKSPACE, admin, conn, item, managerOfA, resetVault, user, workspace } from './vault.harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EngineRequestError, supportsVaultInstance } from '@/lib/engine/client'
import { attachVaultItem, deleteVaultItem, detachVaultItem, getVaultItem, getVaultItemUsage, instanceVaultItem, listVaultItems, patchVaultItem } from '@/lib/engine/vault-client'
import { serviceManifestSchema } from '@/lib/services/manifest'
import { recordAudit } from './audit.service'
import { revokeVaultComposioAccount } from '@/lib/vault/composio'
import { dropMigrationCopy } from '@/lib/vault/copies'
import { loadManifest } from './services.service'
import { VaultConflictError, attachVaultEntry, detachVaultEntry, setVaultEntryCoworkers } from './vault.service'

beforeEach(resetVault)

describe('attaching', () => {
    it('attaches a coworker of a Box the caller manages', async () => {
        await attachVaultEntry('item-1', 'alice', managerOfA)
        expect(attachVaultItem).toHaveBeenCalledWith(conn, 'item-1', 'e-alice')
    })

    it('logs who may use the entry, before and after, and nothing when it changed nothing', async () => {
        vi.mocked(getVaultItem).mockResolvedValue(item({ agentIds: [] }) as never)
        vi.mocked(attachVaultItem).mockResolvedValueOnce(item({ agentIds: ['e-alice'] }) as never)
        await attachVaultEntry('item-1', 'alice', managerOfA)
        expect(recordAudit).toHaveBeenCalledExactlyOnceWith(WORKSPACE, expect.anything(), expect.objectContaining({ action: 'vaultAccessChanged', target: 'Gmail', before: 'No coworker', after: 'Alice' }))

        vi.mocked(recordAudit).mockClear()
        vi.mocked(getVaultItem).mockResolvedValue(item() as never)
        vi.mocked(attachVaultItem).mockResolvedValueOnce(item() as never)
        await attachVaultEntry('item-1', 'alice', managerOfA)
        expect(recordAudit).not.toHaveBeenCalled()
    })

    // The Chief of Staff's own tools (call_agent, its coworker databases) name coworkers by their engine id.
    it('attaches a coworker named by the id the engine knows it by', async () => {
        await attachVaultEntry('item-1', 'e-alice', managerOfA)
        expect(attachVaultItem).toHaveBeenCalledWith(conn, 'item-1', 'e-alice')
    })

    it('names the coworker it cannot find', async () => {
        const refusal = await attachVaultEntry('item-1', 'ghost', admin).catch(err => err)
        expect(refusal).toMatchObject({ code: 'vaultCoworkerNotFound', params: { id: 'ghost' }, message: 'Coworker not found: ghost' })
        expect(attachVaultItem).not.toHaveBeenCalled()
    })

    it('refuses a coworker of a Box the caller only uses, and hides one it cannot see', async () => {
        await expect(attachVaultEntry('item-1', 'bob', managerOfA)).rejects.toMatchObject({ name: 'AccessDeniedError' })
        await expect(attachVaultEntry('item-1', 'carol', managerOfA)).rejects.toMatchObject({ code: 'vaultCoworkerNotFound', params: { id: 'carol' } })
        await expect(attachVaultEntry('item-1', 'e-carol', managerOfA)).rejects.toMatchObject({ code: 'vaultCoworkerNotFound', params: { id: 'e-carol' } })
        await expect(detachVaultEntry('item-1', 'bob', user)).rejects.toMatchObject({ name: 'AccessDeniedError' })
        expect(attachVaultItem).not.toHaveBeenCalled()
        expect(detachVaultItem).not.toHaveBeenCalled()
    })

    it('names the coworker and the variable when the engine refuses a clash', async () => {
        vi.mocked(attachVaultItem).mockRejectedValue(new EngineRequestError(`rerun-engine PUT /vault/item-1/agents/e-alice failed: 409 ${JSON.stringify({ error: 'x', conflicts: [{ agentId: 'e-alice', itemId: 'item-2', kind: 'env', name: 'API_TOKEN' }] })}`, 409))
        const refusal = await attachVaultEntry('item-1', 'alice', admin).catch(err => err)
        expect(refusal).toBeInstanceOf(VaultConflictError)
        expect(refusal.params).toEqual({ name: 'API_TOKEN', coworker: 'Alice' })
        expect(refusal.conflicts).toHaveLength(1)
    })

    it('refuses an entry the engine no longer has', async () => {
        vi.mocked(getVaultItem).mockRejectedValue(new EngineRequestError('404', 404))
        await expect(attachVaultEntry('gone', 'alice', admin)).rejects.toMatchObject({ code: 'vaultItemNotFound' })
    })

    it('gives a whole Box the entry, or takes it back from all of it, one coworker after the other', async () => {
        vi.mocked(attachVaultItem).mockResolvedValue(item() as never)
        vi.mocked(detachVaultItem).mockResolvedValue(item() as never)
        await setVaultEntryCoworkers('item-1', ['alice', 'bob'], true, admin)
        expect(vi.mocked(attachVaultItem).mock.calls.map(call => call[2])).toEqual(['e-alice', 'e-bob'])

        await setVaultEntryCoworkers('item-1', ['alice', 'bob'], false, admin)
        expect(vi.mocked(detachVaultItem).mock.calls.map(call => call[2])).toEqual(['e-alice', 'e-bob'])
    })

    it('stops a whole Box at the first coworker it may not lend to', async () => {
        await expect(setVaultEntryCoworkers('item-1', ['bob', 'alice'], true, managerOfA)).rejects.toMatchObject({ name: 'AccessDeniedError' })
        expect(attachVaultItem).not.toHaveBeenCalled()
    })

    describe("an account lent over the coworker's own install still waiting on its sign-in", () => {
        const pending = [
            item({ id: 'never-signed-in', status: 'needs_auth', tokens: [], agentIds: ['e-alice'] }),
            item({ id: 'signed-out', status: 'needs_auth', tokens: ['gmail'], agentIds: ['e-alice'] }),
            item({ id: 'shared-pending', status: 'needs_auth', tokens: [], agentIds: ['e-alice', 'e-bob'] }),
            item({ id: 'second-account', status: 'needs_auth', tokens: [], instanceId: 'x2', agentIds: ['e-alice'] }),
            item({ id: 'other-app', slug: 'slack', status: 'needs_auth', tokens: [], agentIds: ['e-alice'] }),
        ]

        beforeEach(() => {
            vi.mocked(getVaultItem).mockResolvedValue(item({ id: 'lent', agentIds: [] }) as never)
            vi.mocked(listVaultItems).mockResolvedValue([item({ id: 'lent', agentIds: [] }), ...pending] as never)
            vi.mocked(detachVaultItem).mockImplementation(async (_conn, id, agentId) => {
                const twin = pending.find(other => other.id === id)!
                return { ...twin, agentIds: twin.agentIds.filter(other => other !== agentId) } as never
            })
            vi.mocked(attachVaultItem).mockReset().mockResolvedValue(item({ id: 'lent' }) as never)
        })

        afterEach(() => {
            vi.mocked(detachVaultItem).mockReset().mockResolvedValue({ id: 'item-1' } as never)
        })

        it('takes the install off the coworker first, so the engine sees no clash and the copy cannot take the account along', async () => {
            await attachVaultEntry('lent', 'alice', managerOfA)

            expect(vi.mocked(detachVaultItem).mock.calls.map(call => call[1])).toEqual(['never-signed-in', 'signed-out', 'shared-pending'])
            expect(dropMigrationCopy).toHaveBeenCalledTimes(3)
            const lentAt = vi.mocked(attachVaultItem).mock.invocationCallOrder[0]
            expect(Math.max(...vi.mocked(detachVaultItem).mock.invocationCallOrder, ...vi.mocked(dropMigrationCopy).mock.invocationCallOrder)).toBeLessThan(lentAt)
            expect(attachVaultItem).toHaveBeenCalledWith(conn, 'lent', 'e-alice')
        })

        it('deletes only an install nobody else holds and nobody ever signed in to', async () => {
            await attachVaultEntry('lent', 'alice', managerOfA)

            expect(deleteVaultItem).toHaveBeenCalledTimes(1)
            expect(deleteVaultItem).toHaveBeenCalledWith(conn, 'never-signed-in')
            expect(revokeVaultComposioAccount).not.toHaveBeenCalled()
        })

        it('puts the installs back when the engine refuses the account', async () => {
            vi.mocked(attachVaultItem)
                .mockRejectedValueOnce(new EngineRequestError(`rerun-engine PUT /vault/lent/agents/e-alice failed: 409 ${JSON.stringify({ error: 'x', conflicts: [{ agentId: 'e-alice', itemId: 'item-9', kind: 'env', name: 'GMAIL_KEY' }] })}`, 409))
                .mockResolvedValue(item() as never)

            await expect(attachVaultEntry('lent', 'alice', managerOfA)).rejects.toBeInstanceOf(VaultConflictError)

            expect(vi.mocked(attachVaultItem).mock.calls.slice(1).map(call => call[1])).toEqual(['never-signed-in', 'signed-out', 'shared-pending'])
            expect(deleteVaultItem).not.toHaveBeenCalled()
        })
    })

    describe('an account added before its app took several accounts', () => {
        const GETXAPI = serviceManifestSchema.parse({
            slug: 'getxapi',
            name: 'GetXAPI',
            inputs: [{ key: 'GETXAPI_KEY', label: 'GetXAPI API key', type: 'password', secret: true, required: true }],
            mcpServers: [{ name: 'getxapi', transport: 'stdio', command: 'npx', args: ['-y', '@getxapi/mcp@latest'], env: { GETXAPI_KEY: '${input.GETXAPI_KEY}' } }],
        })
        const legacy = (id: string, over: Record<string, unknown> = {}) =>
            item({ id, slug: 'getxapi', name: 'GetXAPI', tokens: [], envKeys: ['RERUN_SVC_GETXAPI_GETXAPI_KEY'], mcpServers: [{ name: 'getxapi', args: [], env: {}, headers: {} }], ...over })
        const clash = (with_: string, kind = 'env', name = 'RERUN_SVC_GETXAPI_GETXAPI_KEY') =>
            new EngineRequestError(`rerun-engine PUT /vault/second/agents/e-alice failed: 409 ${JSON.stringify({ error: 'x', conflicts: [{ agentId: 'e-alice', itemId: with_, kind, name }] })}`, 409)

        beforeEach(() => {
            vi.mocked(loadManifest).mockResolvedValue(GETXAPI)
            vi.mocked(getVaultItem).mockResolvedValue(legacy('second', { agentIds: ['e-bob'], customLabel: 'Compte X de Rerun' }) as never)
            vi.mocked(listVaultItems).mockResolvedValue([legacy('first', { agentIds: ['e-alice'] }), legacy('second', { agentIds: ['e-bob'] }), legacy('third', { agentIds: [], instanceId: 'zz11zz', label: 'GetXAPI 2' })] as never)
            vi.mocked(attachVaultItem).mockReset().mockRejectedValueOnce(clash('first')).mockResolvedValue(legacy('second') as never)
            vi.mocked(instanceVaultItem).mockImplementation(async (_conn, id, input) => legacy(id, { instanceId: input.instanceId }) as never)
            vi.mocked(getVaultItemUsage).mockResolvedValue(['e-bob'])
        })

        it('gets an instance of its own, then joins the coworker holding the first account', async () => {
            await attachVaultEntry('second', 'alice', admin)

            const [, id, input] = vi.mocked(instanceVaultItem).mock.calls[0]
            const instanceId = input.instanceId
            expect(id).toBe('second')
            expect(instanceId).toMatch(/^[a-z0-9]{6}$/)
            expect(instanceId).not.toBe('zz11zz')
            expect(input).toEqual({
                instanceId,
                label: 'GetXAPI 3',
                servers: { getxapi: `getxapi-${instanceId}` },
                env: { RERUN_SVC_GETXAPI_GETXAPI_KEY: `RERUN_SVC_GETXAPI_${instanceId.toUpperCase()}_GETXAPI_KEY` },
            })
            expect(dropMigrationCopy).toHaveBeenCalledWith(conn, 'e-bob', 'getxapi', expect.objectContaining({ id: 'second' }))
            expect(vi.mocked(attachVaultItem).mock.calls.map(call => call[1])).toEqual(['second', 'second'])
        })

        it('keeps the label its sign-in wrote', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(legacy('second', { label: 'theo@example.com' }) as never)
            await attachVaultEntry('second', 'alice', managerOfA)
            expect(vi.mocked(instanceVaultItem).mock.calls[0][2]).not.toHaveProperty('label')
        })

        it('still refuses a clash with another app, a paid app, an app with nothing to connect and a box that cannot rename', async () => {
            const refused = async () => {
                vi.mocked(attachVaultItem).mockReset().mockRejectedValueOnce(clash('first')).mockResolvedValue(legacy('second') as never)
                await expect(attachVaultEntry('second', 'alice', managerOfA)).rejects.toBeInstanceOf(VaultConflictError)
            }
            vi.mocked(listVaultItems).mockResolvedValue([legacy('first', { slug: 'twitter' }), legacy('second')] as never)
            await refused()
            vi.mocked(listVaultItems).mockResolvedValue([legacy('first'), legacy('second')] as never)

            vi.mocked(getVaultItem).mockResolvedValue(legacy('second', { app: { appSlug: 'linkedin-pro', serverName: 'getxapi' } }) as never)
            await refused()
            vi.mocked(getVaultItem).mockResolvedValue(legacy('second') as never)

            vi.mocked(loadManifest).mockResolvedValue(serviceManifestSchema.parse({ ...GETXAPI, authMethods: [], inputs: [] }))
            await refused()
            vi.mocked(loadManifest).mockResolvedValue(GETXAPI)

            vi.mocked(supportsVaultInstance).mockResolvedValue(false)
            await refused()

            expect(instanceVaultItem).not.toHaveBeenCalled()
        })

        it('rewrites the skill that quotes its variables before the rename, and puts it back when the box refuses', async () => {
            const usage = { slug: 'getxapi-usage', name: 'getxapi-usage', description: 'How', body: 'curl $GETXAPI_KEY' }
            vi.mocked(loadManifest).mockResolvedValue(serviceManifestSchema.parse({ ...GETXAPI, authMethods: [], envKeys: [{ key: 'GETXAPI_KEY', fromInput: 'GETXAPI_KEY' }], skills: [usage] }))
            vi.mocked(getVaultItem).mockResolvedValue(legacy('second', { envKeys: ['GETXAPI_KEY'], skills: [usage] }) as never)

            await attachVaultEntry('second', 'alice', admin)

            const { instanceId } = vi.mocked(instanceVaultItem).mock.calls[0][2]
            expect(patchVaultItem).toHaveBeenCalledExactlyOnceWith(conn, 'second', { skills: [expect.objectContaining({ slug: `getxapi-usage-${instanceId}`, body: `curl $GETXAPI_KEY_${instanceId.toUpperCase()}`, description: expect.stringContaining('"GetXAPI 3"') })] })
            expect(vi.mocked(patchVaultItem).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(instanceVaultItem).mock.invocationCallOrder[0])

            vi.mocked(patchVaultItem).mockClear()
            vi.mocked(attachVaultItem).mockReset().mockRejectedValueOnce(clash('first'))
            vi.mocked(instanceVaultItem).mockRejectedValueOnce(new Error('engine unreachable'))
            await expect(attachVaultEntry('second', 'alice', admin)).rejects.toThrow('engine unreachable')
            expect(patchVaultItem).toHaveBeenLastCalledWith(conn, 'second', { skills: [usage] })
        })

        it('leaves an account that already has an instance as it is', async () => {
            vi.mocked(getVaultItem).mockResolvedValue(legacy('second', { instanceId: 'ab12cd' }) as never)
            await expect(attachVaultEntry('second', 'alice', managerOfA)).rejects.toBeInstanceOf(VaultConflictError)
            expect(instanceVaultItem).not.toHaveBeenCalled()
        })

        it('is renamed only by who may change it: an admin, the box, or whoever manages every coworker holding it', async () => {
            await expect(attachVaultEntry('second', 'alice', managerOfA)).rejects.toBeInstanceOf(VaultConflictError)
            expect(instanceVaultItem).not.toHaveBeenCalled()

            vi.mocked(attachVaultItem).mockReset().mockRejectedValueOnce(clash('first')).mockResolvedValue(legacy('second') as never)
            await attachVaultEntry('second', 'alice', workspace)
            expect(instanceVaultItem).toHaveBeenCalledTimes(1)

            vi.mocked(getVaultItem).mockResolvedValue(legacy('second', { agentIds: [] }) as never)
            vi.mocked(attachVaultItem).mockReset().mockRejectedValueOnce(clash('first')).mockResolvedValue(legacy('second') as never)
            await attachVaultEntry('second', 'alice', managerOfA)
            expect(instanceVaultItem).toHaveBeenCalledTimes(2)
        })

        it('finishes a rename the box was stopped in, with the same instance, then joins', async () => {
            const halfRenamed = legacy('second', {
                agentIds: ['e-bob'],
                instanceId: 'ab12cd',
                envKeys: ['RERUN_SVC_GETXAPI_AB12CD_GETXAPI_KEY', 'RERUN_SVC_GETXAPI_GETXAPI_KEY'],
                tokens: ['getxapi', 'getxapi-ab12cd'],
                mcpServers: [{ name: 'getxapi-ab12cd', args: [], env: {}, headers: {} }],
            })
            vi.mocked(getVaultItem).mockResolvedValue(halfRenamed as never)

            await attachVaultEntry('second', 'alice', admin)

            expect(instanceVaultItem).toHaveBeenCalledWith(conn, 'second', {
                instanceId: 'ab12cd',
                servers: { getxapi: 'getxapi-ab12cd' },
                env: { RERUN_SVC_GETXAPI_GETXAPI_KEY: 'RERUN_SVC_GETXAPI_AB12CD_GETXAPI_KEY' },
            })
            expect(dropMigrationCopy).toHaveBeenCalledWith(conn, 'e-bob', 'getxapi', expect.objectContaining({ id: 'second' }))
            expect(vi.mocked(attachVaultItem).mock.calls.map(call => call[1])).toEqual(['second', 'second'])
        })

        it('still joins when a copy left by the migration cannot be dropped', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            vi.mocked(dropMigrationCopy).mockRejectedValueOnce(new Error('engine unreachable'))
            await expect(attachVaultEntry('second', 'alice', admin)).resolves.toMatchObject({ id: 'second' })
            expect(warn).toHaveBeenCalledWith('[vault] copy of e-bob left in place:', 'engine unreachable')
            warn.mockRestore()
        })
    })

    it('leaves the pending installs alone when the account lent is not signed in either', async () => {
        vi.mocked(attachVaultItem).mockResolvedValue(item({ id: 'lent' }) as never)
        vi.mocked(getVaultItem).mockResolvedValue(item({ id: 'lent', status: 'needs_auth' }) as never)
        await attachVaultEntry('lent', 'alice', admin)
        expect(listVaultItems).not.toHaveBeenCalledWith(conn, 'e-alice')
        expect(deleteVaultItem).not.toHaveBeenCalled()
    })
})
