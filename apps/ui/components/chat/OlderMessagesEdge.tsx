'use client'

import { useTranslations } from 'next-intl'
import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

import { Button } from '@/components/ui/button'
import { SkeletonChat } from '@/components/ui/skeleton'
import { useLoadMoreOnScroll } from '@/hooks/useLoadMoreOnScroll'
import { useScrollUpGesture } from '@/hooks/useScrollUpGesture'

type OlderMessagesEdgeProps = {
    // The element the conversation scrolls in.
    rootRef: RefObject<HTMLElement | null>
    olderLeft: boolean
    loading: boolean
    failed: boolean
    // How many messages the conversation holds: a page too short to push the edge out of view asks
    // for the next one.
    loaded: number
    onLoad: () => void
    onRetry: () => void
}

/**
 * The top of a conversation that holds only its last turns: reaching it reads the turns before. What
 * lands above keeps the person on the message they were reading: the distance to the bottom is held,
 * which stays right whether or not the browser anchors the scroll on its own.
 */
export function OlderMessagesEdge({ rootRef, olderLeft, loading, failed, loaded, onLoad, onRetry }: OlderMessagesEdgeProps) {
    const t = useTranslations('chat.conversation')
    const sentinelRef = useRef<HTMLDivElement | null>(null)
    const fromBottom = useRef<number | null>(null)
    const loadedAtStart = useRef(loaded)

    // Nothing above is read until the person moves up: a chat that opens shows its top for a moment,
    // before it settles at the bottom. A conversation too short to scroll has nothing to move, so it
    // reads on.
    const movedUp = useScrollUpGesture(rootRef, olderLeft)
    const load = useCallback(() => {
        const root = rootRef.current
        if (!movedUp && root && root.scrollHeight > root.clientHeight) return
        fromBottom.current = root ? root.scrollHeight - root.scrollTop : null
        loadedAtStart.current = loaded
        onLoad()
    }, [rootRef, onLoad, loaded, movedUp])
    useLoadMoreOnScroll({ sentinelRef, rootRef, enabled: olderLeft && !loading && !failed, loaded, loadMore: load })

    // The end of the read and the turns it brought can land on two renders, in either order (a chat
    // that streams hands its messages over up to a frame later): the distance holds until they are in.
    useLayoutEffect(() => {
        const root = rootRef.current
        if (!root || fromBottom.current === null) return
        root.scrollTop = root.scrollHeight - fromBottom.current
        if (!loading && (loaded !== loadedAtStart.current || failed || !olderLeft)) fromBottom.current = null
    }, [loading, loaded, failed, olderLeft, rootRef])

    if (!olderLeft) return null
    if (failed) {
        return (
            <Button variant="ghost" size="sm" className="mx-auto flex h-auto whitespace-normal text-center text-xs text-muted-foreground" onClick={onRetry}>
                {t('loadOlderFailed')}
            </Button>
        )
    }
    return (
        <div ref={sentinelRef} data-older-messages className="min-h-px">
            {loading && <SkeletonChat className="py-2" />}
        </div>
    )
}
