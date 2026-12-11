'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { listAgentSessionsAction } from '@/app/api/_actions/session.actions'
import type { SessionHistoryEntry } from '@rerun/contracts'
import { useLoadMoreOnScroll } from '@/hooks/useLoadMoreOnScroll'
import type { HistoryOptions, SessionHistoryFilter } from '@/lib/chat/history-filter'

export type ThreadsRequest = { filter: SessionHistoryFilter; options?: HistoryOptions }

type Pages = { key: string; entries: SessionHistoryEntry[]; before: string | null; failed: boolean }

const SEARCH_DEBOUNCE_MS = 250

const requestOf = (key: string) => (JSON.parse(key) as [string, ThreadsRequest])[1]

/**
 * The threads of the place the list shows: its newest page, then the older ones a page at a time as
 * the end of the list comes into view (a busy coworker has thousands). Another place, or another
 * search, drops whatever the previous one was still bringing.
 */
export function useThreadPages(agentId: string, request: ThreadsRequest | null, rootRef: RefObject<Element | null>) {
    // The request is read through its key: an object in the deps would read the page again on every render.
    const key = request ? JSON.stringify([agentId, request]) : null
    const [pages, setPages] = useState<Pages | null>(null)
    const [loadingOlder, setLoadingOlder] = useState(false)
    const loadingOlderRef = useRef(false)
    const keyRef = useRef(key)
    const sentinelRef = useRef<HTMLDivElement | null>(null)
    const current = pages && pages.key === key ? pages : null

    useEffect(() => {
        keyRef.current = key
    }, [key])

    useEffect(() => {
        if (!key) return
        let alive = true
        const { filter, options } = requestOf(key)
        const read = () =>
            void listAgentSessionsAction(agentId, filter, undefined, options)
                .then(page => alive && setPages({ key, entries: page.entries.filter(entry => entry.kind !== 'general'), before: page.before, failed: false }))
                .catch(() => alive && setPages({ key, entries: [], before: null, failed: false }))
        // A search waits for the typing to pause; a place reads at once.
        const timer = options?.query ? setTimeout(read, SEARCH_DEBOUNCE_MS) : read()
        return () => {
            alive = false
            clearTimeout(timer)
        }
    }, [agentId, key])

    const before = current?.before ?? null
    const loadOlder = useCallback(async () => {
        if (!key || !before || loadingOlderRef.current) return
        loadingOlderRef.current = true
        setLoadingOlder(true)
        const { filter, options } = requestOf(key)
        try {
            const page = await listAgentSessionsAction(agentId, filter, before, options)
            if (keyRef.current !== key) return
            setPages(previous => {
                if (previous?.key !== key) return previous
                // The thread on the edge of two pages comes back on both.
                const known = new Set(previous.entries.map(entry => entry.engineSessionId))
                const older = page.entries.filter(entry => entry.kind !== 'general' && !known.has(entry.engineSessionId))
                return { ...previous, entries: [...previous.entries, ...older], before: older.length > 0 ? page.before : null }
            })
        } catch {
            setPages(previous => (previous?.key === key ? { ...previous, failed: true } : previous))
        } finally {
            loadingOlderRef.current = false
            setLoadingOlder(false)
        }
    }, [agentId, key, before])

    useLoadMoreOnScroll({ sentinelRef, rootRef, enabled: !!before && !loadingOlder && !current?.failed, loaded: current?.entries.length ?? 0, loadMore: loadOlder })

    const update = useCallback((change: (entries: SessionHistoryEntry[]) => SessionHistoryEntry[]) => setPages(previous => (previous ? { ...previous, entries: change(previous.entries) } : previous)), [])
    const retry = useCallback(() => setPages(previous => (previous ? { ...previous, failed: false } : previous)), [])

    return { entries: key ? (current?.entries ?? null) : null, hasOlder: !!before, loadingOlder, failed: !!current?.failed, complete: !!current && !before, sentinelRef, retry, update }
}
