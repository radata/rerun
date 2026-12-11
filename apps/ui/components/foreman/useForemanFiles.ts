'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { FOREMAN_AGENT_ID, MAX_UPLOAD_FILE_BYTES } from '@rerun/contracts'
import { readFileAction } from '@/app/api/_actions/file.actions'
import { readWorkspaceFileAction } from '@/app/api/_actions/workspace-file.actions'
import { foremanCoworkerAction, foremanEngineFilesAction, readForemanFileAction } from '@/app/api/_actions/foreman-file.actions'
import { agentFileRawUrl, foremanFileRawUrl, sharedFileRawUrl } from '@/lib/files/raw-url'
import { useForemanStore } from '@/stores/foreman.store'

// The Foreman's files do not live on a Box: thumbnails, the lightbox and voice playback go
// through the hub's bucket, under this conversation's key.
// On the engine they live in the foreman's own workspace there, once the engine can take them.
// Read as soon as it is called on from its pill too: a screen of its card it opens from there has to
// know the card is there, before the column is ever opened.
export function useForemanFiles({ open, sessionId }: { open: boolean | null; sessionId: string }) {
    const engaged = useForemanStore(state => state.engaged)
    const surface = useForemanStore(state => state.surface)
    const readsEngine = (open === true || engaged) && surface === 'engine'
    const [filesOnEngine, setFilesOnEngine] = useState(false)
    useEffect(() => {
        if (!readsEngine) return
        let cancelled = false
        void foremanEngineFilesAction().then(supported => {
            if (!cancelled) setFilesOnEngine(supported)
        })
        void foremanCoworkerAction().then(capabilities => {
            if (!cancelled) useForemanStore.getState().setCardCapabilities(capabilities)
        })
        return () => {
            cancelled = true
        }
    }, [readsEngine])
    const rawUrlFor = useCallback((path: string) => (filesOnEngine ? agentFileRawUrl(FOREMAN_AGENT_ID, path) : foremanFileRawUrl(sessionId, path)), [filesOnEngine, sessionId])
    const readFile = useCallback((path: string) => (filesOnEngine ? readFileAction(FOREMAN_AGENT_ID, path) : readForemanFileAction(sessionId, path)), [filesOnEngine, sessionId])
    const sharedFiles = useMemo(() => (filesOnEngine ? { rawUrlFor: sharedFileRawUrl, readFile: readWorkspaceFileAction } : undefined), [filesOnEngine])
    // A file joined to an engine question has to land where the foreman's tools can open it, which is
    // its own workspace on the Box. Until the engine can take them, the question carries no paperclip.
    const answerAttachments = useMemo(() => (filesOnEngine ? { target: { kind: 'agent', agentId: FOREMAN_AGENT_ID } as const, maxFileSize: MAX_UPLOAD_FILE_BYTES } : null), [filesOnEngine])
    return { filesOnEngine, rawUrlFor, readFile, sharedFiles, answerAttachments }
}
