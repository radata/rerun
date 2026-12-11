'use client'

import { feedsToExtend, generalWindowStart, messageCreatedAt, type FeedEdge, type TimedMessage } from '@rerun/contracts'
import { useCallback, useEffect, useMemo, useRef } from 'react'

import type { ThreadFeed } from '@/hooks/useAgentThreads'

type MessageFeed = { olderLeft: boolean; loadingOlder: boolean; olderFailed: boolean; loadOlder: () => Promise<void>; retryOlder: () => void }

// How far back a link to a message reads the threads of its time: 20 pages of threads.
const SEEK_PAGE_LIMIT = 20

/**
 * The top of a conversation and where it starts. A thread reads its turns alone; General reads its
 * turns and its threads, each a page at a time, and shows nothing older than the edge of the feed
 * that has read the least far back: reaching the top reads the next page of that feed.
 */
export function useGeneralWindow({ messages, messageFeed, threadFeed, seekId }: { messages: readonly TimedMessage[]; messageFeed: MessageFeed; threadFeed?: ThreadFeed; seekId?: string }) {
    const firstMessageTime = messageCreatedAt(messages[0]) ?? null
    const oldestThread = useMemo(() => {
        let oldest: string | null = null
        for (const thread of threadFeed?.threads ?? []) if (!oldest || thread.createdAt < oldest) oldest = thread.createdAt
        return oldest
    }, [threadFeed?.threads])

    const feeds = useMemo<FeedEdge[] | null>(() => (threadFeed ? [{ oldest: firstMessageTime, olderLeft: messageFeed.olderLeft }, { oldest: oldestThread, olderLeft: threadFeed.olderLeft }] : null), [threadFeed, firstMessageTime, messageFeed.olderLeft, oldestThread])
    const windowStart = feeds ? generalWindowStart(feeds) : null

    const { loadOlder: loadOlderMessages, retryOlder: retryOlderMessages } = messageFeed
    const loadOlderThreads = threadFeed?.loadOlder
    const retryOlderThreads = threadFeed?.retryOlder

    const onLoad = useCallback(() => {
        if (!feeds) return void loadOlderMessages()
        const [readMessages, readThreads] = feedsToExtend(feeds)
        if (readMessages) void loadOlderMessages()
        if (readThreads) void loadOlderThreads?.()
    }, [feeds, loadOlderMessages, loadOlderThreads])

    const onRetry = useCallback(() => {
        retryOlderMessages()
        retryOlderThreads?.()
    }, [retryOlderMessages, retryOlderThreads])

    // A link to a message of General reads its turns back to it; the threads of its time follow, or
    // the message would stay above the window.
    const seekTime = useMemo(() => (seekId ? messageCreatedAt(messages.find(message => message.id === seekId)) ?? null : null), [seekId, messages])
    const seeking = useRef<{ id: string | undefined; pages: number }>({ id: undefined, pages: 0 })
    const threadsBusy = !threadFeed || threadFeed.loadingOlder || threadFeed.olderFailed || !threadFeed.olderLeft
    useEffect(() => {
        if (!seekId || !seekTime || windowStart === null || threadsBusy) return
        if (new Date(seekTime).getTime() >= windowStart) return
        if (seeking.current.id !== seekId) seeking.current = { id: seekId, pages: 0 }
        if (seeking.current.pages >= SEEK_PAGE_LIMIT) return
        seeking.current.pages++
        void loadOlderThreads?.()
    }, [seekId, seekTime, windowStart, threadsBusy, loadOlderThreads])

    const edge = {
        olderLeft: messageFeed.olderLeft || !!threadFeed?.olderLeft,
        loading: messageFeed.loadingOlder || !!threadFeed?.loadingOlder,
        failed: messageFeed.olderFailed || !!threadFeed?.olderFailed,
        loaded: messages.length + (threadFeed?.threads.length ?? 0),
        onLoad,
        onRetry,
    }
    return { edge, windowStart }
}
