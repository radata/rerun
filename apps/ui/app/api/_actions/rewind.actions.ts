'use server'

import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { shareWorkspaceRewind, unshareWorkspaceRewind } from '@/app/api/_services/rewind.service'

export async function shareRewindAction(): Promise<string> {
    return shareWorkspaceRewind(await requireWorkspaceContext())
}

export async function unshareRewindAction(): Promise<void> {
    await unshareWorkspaceRewind(await requireWorkspaceContext())
}
