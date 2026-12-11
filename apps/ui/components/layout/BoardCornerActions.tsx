'use client'

import { useEffect, useRef } from 'react'

import { WhatsNewCornerCard } from '@/components/changelog/WhatsNewCorner'
import { RewindCornerCard } from '@/components/rewind/RewindEntry'
import { GettingStartedPill } from '@/components/foreman/getting-started/GettingStartedPill'
import { WorkspaceInbox } from '@/components/notifications/WorkspaceInbox'

// The bottom is not always the bottom: the cookie banner is `fixed bottom-0 z-60` on mobile, so the
// buttons sit on the inset it publishes, like the bar they align with. The row publishes its width:
// the Foreman orb, parked in this corner, sits just to its right.
export function BoardCornerActions() {
    const rowRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const row = rowRef.current
        if (!row) return
        const root = document.documentElement
        const observer = new ResizeObserver(() => root.style.setProperty('--board-corner-width', `${row.offsetWidth}px`))
        observer.observe(row)
        return () => {
            observer.disconnect()
            root.style.removeProperty('--board-corner-width')
        }
    }, [])

    return (
        // The Foreman's orb sits right of the row, on the same level: once the inbox opens into a card, the
        // card goes over it, or the orb hides the buttons at the end of its footer on a phone.
        <div ref={rowRef} className="group/corner absolute bottom-[calc(1rem+var(--chrome-bottom-inset))] start-4 z-40 flex items-center gap-2 has-[[data-inbox-card]]:z-[41]">
            {/* Perched where the inbox announces an arrival: it gives way while the inbox speaks. No room
                for it on a phone, where the menu keeps the updates. */}
            <div className="absolute bottom-full start-0 flex flex-col gap-2 pb-2 empty:hidden max-sm:hidden group-has-[[data-inbox-card]]/corner:hidden group-has-[[data-inbox-announcement]]/corner:hidden">
                <RewindCornerCard />
                <WhatsNewCornerCard />
            </div>
            <WorkspaceInbox />
            <GettingStartedPill />
        </div>
    )
}
