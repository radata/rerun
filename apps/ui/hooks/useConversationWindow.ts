'use client'

import { engineMessageIdOf, MESSAGE_SEEK_PAGES, turnsToCover } from '@rerun/contracts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import type { TranscriptPage, TranscriptTail } from '@/lib/chat/session-snapshot'
import { keepOlderTurns, lastEngineUserId, withOlderPage, withTail } from '@/lib/chat/transcript-window'

type Identified = { id: string; role: string }
type SetMessages<M> = (update: M[] | ((messages: M[]) => M[])) => void

type ConversationWindowOptions<M extends Identified> = {
    // A new identity marks another conversation: what is known of the older turns starts over.
    conversationId: string | null
    messages: readonly M[]
    messagesRef: RefObject<M[]>
    setMessages: SetMessages<M>
    // What follows `from`, the last message of the user the chat holds; without one, the last `turns`
    // turns. Null when the read failed.
    fetchTail: (from: string | null, turns?: number) => Promise<TranscriptTail | null>
    // The turns before `before`, the first message the chat holds. Throws when the read failed.
    fetchOlder: (before: string) => Promise<TranscriptPage>
    // A message a link opened the conversation on: older turns are read until it is there.
    seekId?: string
}

/**
 * A conversation holds its last turns, and older ones as the person scrolls up: a long one never
 * reaches the screen whole. `readHistory` is the conversation as far as it is read, for everything
 * that used to read the whole transcript again (a run that ended, a reconnect, the ids of a message
 * just streamed); `applyHistory` puts such a read on screen without losing the older turns that
 * arrived meanwhile.
 */
export function useConversationWindow<M extends Identified>({ conversationId, messages, messagesRef, setMessages, fetchTail, fetchOlder, seekId }: ConversationWindowOptions<M>) {
    const [olderLeft, setOlderLeft] = useState(false)
    const [loadingOlder, setLoadingOlder] = useState(false)
    const [olderFailed, setOlderFailed] = useState(false)
    const loadingRef = useRef(false)

    const [shownId, setShownId] = useState(conversationId)
    if (shownId !== conversationId) {
        setShownId(conversationId)
        setOlderLeft(false)
        setOlderFailed(false)
    }

    // A read answers for the conversation it left from: the chat on screen may have changed meanwhile.
    const conversationIdRef = useRef(conversationId)
    useLayoutEffect(() => {
        conversationIdRef.current = conversationId
    })

    // What a first read of the conversation said: whether older turns are left above it.
    const openOn = useCallback((page: Pick<TranscriptPage, 'olderCursor'>) => setOlderLeft(page.olderCursor !== null), [])

    const readHistory = useCallback(async (): Promise<M[]> => {
        const asked = conversationIdRef.current
        const held = messagesRef.current
        const from = lastEngineUserId(held)
        const tail = await (from ? fetchTail(from) : fetchTail(null, turnsToCover(held)))
        if (!tail) throw new Error('The conversation could not be read')
        if (asked !== conversationIdRef.current) throw new Error('Another conversation is on screen')
        if (!tail.from) setOlderLeft(tail.olderCursor !== null)
        return withTail(messagesRef.current, tail)
    }, [fetchTail, messagesRef])

    const applyHistory = useCallback((next: M[]) => setMessages(live => keepOlderTurns(live, next)), [setMessages])

    const loadOlder = useCallback(async () => {
        const first = messagesRef.current[0]?.id
        if (!olderLeft || loadingRef.current || !first || !engineMessageIdOf(first)) return
        const asked = conversationIdRef.current
        loadingRef.current = true
        setLoadingOlder(true)
        setOlderFailed(false)
        try {
            const page = await fetchOlder(first)
            if (asked !== conversationIdRef.current) return
            setMessages(live => withOlderPage(live, page))
            setOlderLeft(page.olderCursor !== null)
        } catch {
            setOlderFailed(true)
        } finally {
            loadingRef.current = false
            setLoadingOlder(false)
        }
    }, [olderLeft, fetchOlder, messagesRef, setMessages])

    const retryOlder = useCallback(() => setOlderFailed(false), [])

    const seeking = useRef<{ id: string | undefined; pages: number }>({ id: undefined, pages: 0 })
    useEffect(() => {
        if (!seekId || !engineMessageIdOf(seekId) || !olderLeft || loadingOlder || olderFailed) return
        if (messages.some(message => message.id === seekId)) return
        if (seeking.current.id !== seekId) seeking.current = { id: seekId, pages: 0 }
        if (seeking.current.pages >= MESSAGE_SEEK_PAGES) return
        seeking.current.pages++
        void loadOlder()
    }, [seekId, olderLeft, loadingOlder, olderFailed, messages, loadOlder])

    return { olderLeft, loadingOlder, olderFailed, openOn, readHistory, applyHistory, loadOlder, retryOlder }
}
