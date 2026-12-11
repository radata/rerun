'use client'

import { clearTabWorkspace, readUrlWorkspace, tabWorkspaceAtLoad } from '@/lib/workspace/tab-workspace'
import { useEffect } from 'react'

// An organization's team arriving at its address goes to its console, not to the client last opened from it.
// The server cannot tell that arrival from a reload; the tab can: a reload was already in a workspace.
export function ConsoleUnlessTabPinned() {
    useEffect(() => {
        if (tabWorkspaceAtLoad() !== null || readUrlWorkspace() !== null) return
        // The session pins the client this page opened as it mounts, after this effect: the tab leaves without it,
        // or its next arrival would look like a reload.
        window.addEventListener('pagehide', clearTabWorkspace, { once: true })
        window.location.replace('/organization')
    }, [])
    return null
}
