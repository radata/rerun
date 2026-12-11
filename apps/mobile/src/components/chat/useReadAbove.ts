import { useEffect, useRef } from 'react'

// A thread too short to scroll fills no more than its view.
const FITS_SLOP_PX = 1

/**
 * When the top of a thread reads what is above it: once the person has dragged the thread, as they
 * near its top, or at once when the thread is too short to scroll. A thread opens scrolled to its end,
 * and that scroll alone passes over the top of a short one: it reads nothing. Forgotten for another
 * conversation.
 */
export function useReadAbove(conversationId: string | null, readAbove: () => void) {
    const dragged = useRef(false)
    const viewport = useRef(0)
    useEffect(() => {
        dragged.current = false
    }, [conversationId])
    return {
        onDragStart: () => {
            dragged.current = true
        },
        onViewport: (height: number) => {
            viewport.current = height
        },
        onScroll: (offsetY: number, contentHeight: number, viewportHeight: number) => {
            if (offsetY < viewportHeight && (dragged.current || contentHeight <= viewportHeight + FITS_SLOP_PX)) readAbove()
        },
        onContentHeight: (height: number) => {
            if (viewport.current > 0 && height <= viewport.current + FITS_SLOP_PX) readAbove()
        },
    }
}
