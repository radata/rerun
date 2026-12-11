import { useEffect, useState, type RefObject } from 'react'

const UP_KEYS = new Set(['PageUp', 'ArrowUp', 'Home'])
const MIDDLE_BUTTON = 1
// A finger that moves less than this is a tap, not a scroll.
const TOUCH_SLOP_PX = 4

/**
 * Whether the person has moved up the element on their own: the wheel turned up, a finger dragged
 * down, a key that scrolls up, a press on its scrollbar or of the middle button (its autoscroll). A scroll the page does by itself (settling at
 * the bottom of a chat that opens) is none of them. Forgotten whenever `active` goes false.
 */
export function useScrollUpGesture(rootRef: RefObject<HTMLElement | null>, active: boolean): boolean {
    const [moved, setMoved] = useState(false)
    const [wasActive, setWasActive] = useState(active)
    if (wasActive !== active) {
        setWasActive(active)
        if (!active) setMoved(false)
    }

    useEffect(() => {
        const root = rootRef.current
        if (!active || moved || !root) return
        const arm = () => setMoved(true)
        let touchY: number | null = null
        const onWheel = (event: WheelEvent) => event.deltaY < 0 && arm()
        const onTouchStart = (event: TouchEvent) => {
            touchY = event.touches[0]?.clientY ?? null
        }
        const onTouchMove = (event: TouchEvent) => {
            const y = event.touches[0]?.clientY
            if (touchY !== null && y !== undefined && y - touchY > TOUCH_SLOP_PX) arm()
        }
        const onKeyDown = (event: KeyboardEvent) => (UP_KEYS.has(event.key) || (event.key === ' ' && event.shiftKey)) && arm()
        // A press on the element itself, not on what it holds, is a press on its scrollbar.
        const onPointerDown = (event: PointerEvent) => (event.target === root || event.button === MIDDLE_BUTTON) && arm()
        root.addEventListener('wheel', onWheel, { passive: true })
        root.addEventListener('touchstart', onTouchStart, { passive: true })
        root.addEventListener('touchmove', onTouchMove, { passive: true })
        root.addEventListener('keydown', onKeyDown)
        root.addEventListener('pointerdown', onPointerDown)
        return () => {
            root.removeEventListener('wheel', onWheel)
            root.removeEventListener('touchstart', onTouchStart)
            root.removeEventListener('touchmove', onTouchMove)
            root.removeEventListener('keydown', onKeyDown)
            root.removeEventListener('pointerdown', onPointerDown)
        }
    }, [rootRef, active, moved])

    return moved
}
