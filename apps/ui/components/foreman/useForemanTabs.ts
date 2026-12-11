'use client'

import { FOREMAN_AGENT_ID, type ThreadRow } from '@rerun/contracts'
import { useCallback, useEffect, useMemo, useRef } from 'react'


import { useOpenChatsSync } from '@/hooks/useOpenChatsSync'
import { isGeneralTab, loadFromStorage, useSessionTabs, type SessionTab } from '@/hooks/useSessionTabs'
import { useSession } from '@/supabase/session/SessionProvider'

type ForemanTabsOptions = {
    /** The conversation on screen: General's id, or one of its threads. */
    sessionId: string
    inThread: boolean
    /** The "New conversation" last opened, until it is left: it has an id before the hub writes it down. */
    draftId: string | null
    /** The thread on screen is a "New conversation" nobody has written in yet. */
    blankDraft: boolean
    /** Moves on each time a thread is asked for, the one on screen included. */
    threadOpenRequest: number
    threads: ThreadRow[]
    untitled: string
    /** The Chief of Staff of the engine is known: only it has threads, and until then the tabs decide nothing. */
    hasThreads: boolean
    /** The engine's Chief of Staff, its chat in front of the person. */
    onScreen: boolean
    onShowGeneral: () => void
    onOpenThread: (id: string) => void
}

/**
 * The Chief of Staff's open conversations, wherever its column is: General, then the threads opened
 * here, kept across reloads and devices. The store says which conversation is on screen; the tabs
 * follow it, whoever opened it (+, the history, a notification).
 */
export function useForemanTabs({ sessionId, inThread, draftId, blankDraft, threadOpenRequest, threads, untitled, hasThreads, onScreen, onShowGeneral, onOpenThread }: ForemanTabsOptions) {
    // The foreman's id is the same in every workspace: its tabs are kept per workspace.
    const workspaceId = useSession().workspace?.id
    const storageKey = `${FOREMAN_AGENT_ID}:${workspaceId ?? 'none'}`
    const sessionTabs = useSessionTabs(storageKey)
    const { tabs, activeIndex, selectTab, closeTab, closeOtherTabs, moveTab, openTab, updateTabTitle } = sessionTabs

    // The store opens on General after a reload, the tabs on the conversation left on this device (RER-679):
    // it comes back once, and the hub's arrival then moves it to General if another device was picked since,
    // which it would not if the return counted as a thread asked for. Read while rendering: the workspace is
    // known after the first render, and an effect of that commit already writes the tabs of its key again.
    const leftOnLoad = useMemo(() => {
        if (workspaceId === undefined) return null
        const kept = loadFromStorage(storageKey)
        const tab = kept?.tabs[kept.activeIndex]
        return tab?.id && !isGeneralTab(tab) ? tab.id : null
    }, [workspaceId, storageKey])
    const restoredFor = useRef<string | null>(null)
    const restoreRequest = useRef<number | null>(null)

    // The store keeps a single draft: a "New conversation" left before anything was written in it has nothing
    // to reopen, so its tab goes with it.
    const blankDraftOnScreen = useRef<string | null>(null)
    useEffect(() => {
        // Until the surface is known no thread is on screen: going back to General then would be taken for
        // a pick once the thread came back, and would write over the tab left on this device.
        if (!hasThreads) return
        if (workspaceId !== undefined && restoredFor.current !== storageKey) {
            restoredFor.current = storageKey
            if (leftOnLoad && !inThread) {
                restoreRequest.current = threadOpenRequest + 1
                onOpenThread(leftOnLoad)
                return
            }
        }
        const leftDraft = blankDraftOnScreen.current
        if (leftDraft && leftDraft !== sessionId) {
            const index = tabs.findIndex(tab => !isGeneralTab(tab) && tab.id === leftDraft)
            if (index !== -1) closeTab(index)
        }
        if (inThread) openTab(sessionId, untitled)
        else selectTab(0)
    }, [hasThreads, workspaceId, storageKey, leftOnLoad, inThread, sessionId, untitled, tabs, threadOpenRequest, openTab, selectTab, closeTab, onOpenThread])
    useEffect(() => {
        blankDraftOnScreen.current = inThread && blankDraft ? sessionId : null
    }, [inThread, blankDraft, sessionId])

    const rowById = useMemo(() => new Map(threads.map(row => [row.id, row])), [threads])
    // Never read from the list alone: it arrives after the tabs, and holds only the latest threads.
    const syncable = useCallback((id: string) => id !== draftId || rowById.has(id), [draftId, rowById])
    const { resume, dismiss, stay, pickGeneral } = useOpenChatsSync({ agentId: FOREMAN_AGENT_ID, storageKey, tabs: sessionTabs, onScreen, syncable, generalPickedByTab: false, onShowGeneral })

    useEffect(() => {
        if (threadOpenRequest > 0 && threadOpenRequest !== restoreRequest.current) stay()
    }, [threadOpenRequest, stay])

    const showGeneral = useCallback(() => {
        pickGeneral()
        onShowGeneral()
    }, [pickGeneral, onShowGeneral])

    const show = useCallback(
        (index: number) => {
            const id = tabs[index]?.id
            if (index === 0 || !id) showGeneral()
            else onOpenThread(id)
        },
        [tabs, showGeneral, onOpenThread]
    )

    const close = useCallback(
        (index: number) => {
            if (isGeneralTab(tabs[index])) return
            if (index === activeIndex) {
                const rest = tabs.filter((_, i) => i !== index)
                const next = rest[Math.min(index, rest.length - 1)]
                if (!next?.id || isGeneralTab(next)) showGeneral()
                else onOpenThread(next.id)
            }
            closeTab(index)
        },
        [tabs, activeIndex, showGeneral, onOpenThread, closeTab]
    )

    // The store says which conversation is on screen: the one kept is shown before the others close.
    const closeOthers = useCallback(
        (index: number, stays: (tab: SessionTab) => boolean) => {
            if (index !== activeIndex) show(index)
            closeOtherTabs(index, stays)
        },
        [activeIndex, show, closeOtherTabs]
    )

    return { tabs, activeIndex, rowById, show, close, closeOthers, move: moveTab, showGeneral, updateTabTitle, resume, dismissResume: dismiss }
}

export type ForemanTabs = ReturnType<typeof useForemanTabs>
