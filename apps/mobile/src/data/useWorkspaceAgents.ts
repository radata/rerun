import type { BoardAgent } from '@rerun/contracts'

import { fetchBoardAgents } from '@/api/board'
import type { Caller } from '@/api/client'
import { useAuth } from '@/auth/AuthProvider'
import { loadHub, useHub } from '@/data/hub-store'
import { cachedBoard } from '@/data/local-cache'

const agentsKey = (workspaceId: number) => `agents:${workspaceId}`

// The coworkers of the workspace, for a screen that names or draws them outside the Home: served from
// the board the Home kept while a fresh read lands. Null until either answers.
export function useWorkspaceAgents(): BoardAgent[] | null {
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const { value } = useHub(accessToken && workspaceId !== undefined ? agentsKey(workspaceId) : null, () => fetchBoardAgents({ accessToken: accessToken!, workspaceId: workspaceId! }))
    return value ?? (workspaceId === undefined ? null : (cachedBoard(workspaceId).read()?.agents ?? null))
}

// Read again for a coworker that joined the workspace while the app is open: the list is otherwise
// only read when a screen opens or the app comes back to the foreground.
export function reloadWorkspaceAgents(caller: Caller): void {
    void loadHub(agentsKey(caller.workspaceId), () => fetchBoardAgents(caller), undefined, { again: true }).catch(() => {})
}
