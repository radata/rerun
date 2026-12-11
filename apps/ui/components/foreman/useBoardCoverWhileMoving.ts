'use client'

import { useEffect, useRef } from 'react'
import type { ForemanDockSide } from '@/lib/foreman-layout'
import { useBoardCoverStore } from '@/stores/board-cover.store'

const TRANSITION_MS = 300

// Resizing the grid track resizes the board's GPU layer on every frame: freeze it for the
// transition, through the channel that already pauses the board under a dialog. Not at mount,
// otherwise the landing of the tiles on the board's first render would be frozen. Opening or
// closing the floating window touches no track: nothing to freeze there. Dragging the column
// freezes it for as long as the drag lasts.
export function useBoardCoverWhileMoving(dockedSide: ForemanDockSide | null, dragging: boolean) {
    const mounted = useRef(false)
    useEffect(() => {
        if (!mounted.current) {
            mounted.current = true
            return
        }
        let released = false
        const release = useBoardCoverStore.getState().cover()
        const releaseOnce = () => {
            if (released) return
            released = true
            release()
        }
        const timer = setTimeout(releaseOnce, TRANSITION_MS + 20)
        return () => {
            clearTimeout(timer)
            releaseOnce()
        }
    }, [dockedSide])

    useEffect(() => {
        if (!dragging) return
        return useBoardCoverStore.getState().cover()
    }, [dragging])
}
