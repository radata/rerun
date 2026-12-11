import type { RewindView } from '@rerun/contracts'

// The Rewind the Home just read, so the story opens on it without asking the hub again.
let latest: { workspaceId: number; view: RewindView } | null = null

export function keepRewind(workspaceId: number, view: RewindView) {
    latest = { workspaceId, view }
}

export function keptRewind(workspaceId: number): RewindView | null {
    return latest?.workspaceId === workspaceId ? latest.view : null
}
