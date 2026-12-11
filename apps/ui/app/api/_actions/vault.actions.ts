'use server'

import type { CoworkerVault, VaultCoworker, VaultItemHealth, VaultItemSummary, VaultListing } from '@rerun/contracts'

import { addTestedVaultMcp, addVaultSecret, addVaultService, editVaultMcp, reconfigureVaultService, vaultCatalog, vaultPopularApps, type AddVaultMcpInput, type EditVaultMcpInput, type AddVaultSecretInput, type AddVaultServiceInput, type VaultAddResult, type VaultCatalogApp } from '@/app/api/_services/vault-install.service'
import { requireLightSessionActor } from '@/app/api/_auth/access'
import { attachVaultPaidAccount, detachVaultPaidAccount, vaultPaidAccounts, type VaultPaidAccount } from '@/app/api/_services/vault-apps.service'
import { isAppSlug } from '@/lib/apps/types'
import {
    attachVaultEntry,
    deleteVaultEntry,
    detachVaultEntry,
    listVault,
    markVaultEntryAuthorized,
    renameVaultEntry,
    setVaultEntryCoworkers,
    shareVaultEntry,
    testVaultEntry,
    vaultEntryUsage,
    vaultSignedOutCount,
    coworkerVault,
} from '@/app/api/_services/vault.service'
import { failureOf, type ActionFailure } from '@/lib/i18n/action-error'
import type { ConnectionTest } from '@/lib/services/connection-test'
import { requireFeatureContext } from '@/lib/workspace/features.server'

type Result<T> = { ok: true; result: T } | ActionFailure

async function attempt<T>(run: () => Promise<T>): Promise<Result<T>> {
    try {
        return { ok: true, result: await run() }
    } catch (err) {
        return failureOf(err)
    }
}

export async function listVaultAction(): Promise<Result<VaultListing>> {
    await requireFeatureContext('vault')
    return attempt(() => listVault())
}

export async function addVaultServiceAction(input: AddVaultServiceInput): Promise<Result<VaultAddResult>> {
    await requireFeatureContext('vault')
    return attempt(() => addVaultService(input))
}

export async function reconfigureVaultServiceAction(itemId: string, values: Record<string, string>, authMethodId?: string): Promise<Result<VaultAddResult>> {
    await requireFeatureContext('vault')
    return attempt(() => reconfigureVaultService(itemId, values, authMethodId))
}

export async function attachVaultEntryAction(itemId: string, agentId: string): Promise<Result<VaultItemSummary>> {
    await requireFeatureContext('vault')
    return attempt(() => attachVaultEntry(itemId, agentId))
}

export async function detachVaultEntryAction(itemId: string, agentId: string): Promise<Result<VaultItemSummary>> {
    await requireFeatureContext('vault')
    return attempt(() => detachVaultEntry(itemId, agentId))
}

export async function setVaultEntryCoworkersAction(itemId: string, agentIds: string[], on: boolean): Promise<Result<VaultItemSummary | null>> {
    await requireFeatureContext('vault')
    return attempt(() => setVaultEntryCoworkers(itemId, agentIds, on))
}

export async function shareVaultEntryAction(itemId: string, sharedWithAll: boolean): Promise<Result<VaultItemSummary>> {
    await requireFeatureContext('vault')
    return attempt(() => shareVaultEntry(itemId, sharedWithAll))
}

export async function renameVaultEntryAction(itemId: string, name: string | null): Promise<Result<VaultItemSummary>> {
    await requireFeatureContext('vault')
    return attempt(() => renameVaultEntry(itemId, name))
}

export async function vaultEntryUsageAction(itemId: string): Promise<Result<{ coworkers: VaultCoworker[]; hidden: number }>> {
    await requireFeatureContext('vault')
    return attempt(() => vaultEntryUsage(itemId))
}

export async function deleteVaultEntryAction(itemId: string): Promise<Result<{ detached: VaultCoworker[] }>> {
    await requireFeatureContext('vault')
    return attempt(() => deleteVaultEntry(itemId))
}

export async function testVaultEntryAction(itemId: string): Promise<Result<VaultItemHealth>> {
    await requireFeatureContext('vault')
    return attempt(() => testVaultEntry(itemId))
}

export async function markVaultEntryAuthorizedAction(itemId: string): Promise<Result<VaultItemSummary>> {
    await requireFeatureContext('vault')
    return attempt(() => markVaultEntryAuthorized(itemId))
}

export async function vaultCatalogAction(query?: string): Promise<Result<VaultCatalogApp[]>> {
    await requireFeatureContext('vault')
    return attempt(async () => {
        const actor = await requireLightSessionActor()
        return vaultCatalog(actor.workspaceId, query)
    })
}

export async function vaultPopularAppsAction(): Promise<Result<VaultCatalogApp[]>> {
    await requireFeatureContext('vault')
    return attempt(async () => {
        const actor = await requireLightSessionActor()
        return vaultPopularApps(actor.workspaceId)
    })
}

export async function vaultSignedOutCountAction(): Promise<number> {
    return vaultSignedOutCount()
}

export async function coworkerVaultAction(agentId: string): Promise<CoworkerVault | null> {
    try {
        await requireFeatureContext('vault')
        return await coworkerVault(agentId)
    } catch {
        return null
    }
}

export async function addVaultSecretAction(input: AddVaultSecretInput): Promise<Result<VaultItemSummary>> {
    await requireFeatureContext('vault')
    return attempt(() => addVaultSecret(input))
}

export async function addVaultMcpAction(input: AddVaultMcpInput): Promise<Result<{ item: VaultItemSummary; test: ConnectionTest | null }>> {
    await requireFeatureContext('vault')
    return attempt(() => addTestedVaultMcp(input))
}

export async function editVaultMcpAction(itemId: string, input: EditVaultMcpInput): Promise<Result<{ item: VaultItemSummary; test: ConnectionTest | null }>> {
    await requireFeatureContext('vault')
    return attempt(() => editVaultMcp(itemId, input))
}

export async function vaultPaidAccountsAction(): Promise<Result<VaultPaidAccount[]>> {
    return attempt(() => vaultPaidAccounts())
}

export async function attachVaultPaidAccountAction(slug: string, connectionId: string, agentId: string): Promise<Result<null>> {
    await requireFeatureContext('vault')
    return attempt(async () => {
        if (!isAppSlug(slug)) throw new Error('Unknown paid app')
        await attachVaultPaidAccount(slug, connectionId, agentId)
        return null
    })
}

export async function detachVaultPaidAccountAction(slug: string, connectionId: string, agentId: string): Promise<Result<null>> {
    await requireFeatureContext('vault')
    return attempt(async () => {
        if (!isAppSlug(slug)) throw new Error('Unknown paid app')
        await detachVaultPaidAccount(slug, connectionId, agentId)
        return null
    })
}
