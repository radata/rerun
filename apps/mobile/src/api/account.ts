import { mobileApi, type Me, type WorkspaceSummary } from '@rerun/contracts'

import { hub } from '@/api/client'

// Before a workspace is picked: the account's own calls need none.
type AccountCaller = { accessToken: string; workspaceId?: number | null }

export async function fetchMe({ accessToken, workspaceId }: AccountCaller): Promise<Me> {
    return hub(mobileApi.getMe, { accessToken, workspaceId })
}

export async function fetchWorkspaces({ accessToken }: AccountCaller): Promise<WorkspaceSummary[]> {
    return hub(mobileApi.listWorkspaces, { accessToken })
}

export async function fetchDeletionBlockers({ accessToken }: AccountCaller) {
    return (await hub(mobileApi.getAccountDeletion, { accessToken })).blockers
}

export async function deleteAccount({ accessToken }: AccountCaller): Promise<void> {
    await hub(mobileApi.deleteAccount, { accessToken, body: { confirmation: 'DELETE' } })
}
