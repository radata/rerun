'use client'

import { usePrefersReducedMotion } from '@rerun/ui/motion'
import { type CSSProperties, useEffect, type ReactNode } from 'react'

import { ForemanColumn } from '@/components/foreman/ForemanColumn'
import { ForemanDropPreview } from '@/components/foreman/ForemanDropPreview'
import { useForemanThreadsSync } from '@/components/foreman/useForemanThreads'
import { AppBootCover } from '@/components/layout/AppBootCover'
import { MachineHealthBanner } from '@/components/layout/MachineHealthBanner'
import { ProviderStatusBanner } from '@/components/layout/ProviderStatusBanner'
import { useForemanInCenter } from '@/components/workspace-view/useForemanInCenter'
import { useWorkspaceView } from '@/components/workspace-view/WorkspaceViewProvider'
import { DEFAULT_FOREMAN_PLACEMENT, type ForemanPlacement, dockedForemanSide, loadForemanPlacement } from '@/lib/foreman-layout'
import { FOREMAN_COLUMN_QUERY, loadForemanOpen } from '@/lib/foreman-open'
import { useResolvedIsMobile } from '@rerun/ui/primitives'
import { cn } from '@/lib/utils'
import { useBoardStore } from '@/stores/board.store'
import { useForemanStore } from '@/stores/foreman.store'
import { useForemanVisible } from '@/components/foreman/useForemanVisible'
import { ForemanSurfaceSync } from '@/components/foreman/useForemanSurface'
import { useBrand } from '@/components/brand/BrandProvider'
import { hasChiefOfStaff } from '@rerun/contracts'

/**
 * The dashboard frame: the board card and, docked to its right or left, the orb's chat. Docked,
 * opening the chat retracts the card instead of covering it, and the chat sits on the frame,
 * outside the card: that is what sets the Foreman apart from everything living on the board.
 * Floating, it leaves the grid and sits in a corner, over the card which takes the full width.
 *
 * `initialOpen` is what the cookie said: the server already renders the right column, otherwise it
 * would slide open on every load. `null` = no known preference, and then the screen default speaks:
 * open from `md`, closed below, two things the breakpoint classes can serve at once without
 * measuring anything.
 *
 * A workspace out of onboarding with no machine has no Foreman: the column stays mounted, it is
 * what re-reads the phase, but it takes neither a track nor room on screen.
 */
export function BoardChatSplit({ initialOpen, initialPlacement, children }: { initialOpen: boolean | null; initialPlacement: ForemanPlacement | null; children: ReactNode }) {
    useForemanThreadsSync()
    const visible = useForemanVisible()
    const chiefOfStaff = hasChiefOfStaff(useBrand())
    const requested = useForemanStore(state => state.open)
    const resolved = requested ?? initialOpen
    // The Simple view, from `md`: the column takes the middle beside the list, and only while no coworker
    // is open there. Its place on the board is neither read nor written.
    const { view } = useWorkspaceView()
    const phone = useResolvedIsMobile(FOREMAN_COLUMN_QUERY)
    const simple = view === 'simple' && phone === false
    const inCenter = useForemanInCenter()
    const open = visible ? (simple ? inCenter : resolved) : false
    const chosenPlacement = useForemanStore(state => state.placement) ?? initialPlacement ?? DEFAULT_FOREMAN_PLACEMENT
    const placement: ForemanPlacement = simple ? { ...chosenPlacement, mode: 'dock', side: 'right' } : chosenPlacement
    const dragging = useForemanStore(state => state.dropTarget !== null)
    const docked = dockedForemanSide({ open, placement, dragging })
    const reduceMotion = usePrefersReducedMotion()
    const accountSwitches = useForemanStore(state => state.accountSwitches)
    const onboarded = useForemanStore(state => state.funnel === 'companion')

    // The server HTML is already painted when hydration starts: nothing here can happen before the
    // first paint, that is the whole point of the cookie. This effect only settles the `null`, and
    // closes the column on a phone, where it is a sheet over the board.
    useEffect(() => {
        useForemanStore.getState().restoreOpen(loadForemanOpen())
        useForemanStore.getState().restorePlacement(loadForemanPlacement())
    }, [])

    // An open agent sheet, wherever it comes from, hides the column while it stays there. Selecting
    // a Box no longer opens a sheet: it does not count. Never during the funnel: the column leads
    // there, and closing it in front of the welcome card would raise an anonymous visitor's account
    // wall (HomeContent).
    useEffect(() => {
        if (!visible) return
        return useBoardStore.subscribe((board, prev) => {
            const sheetOpen = board.selectedAgentId !== null
            const sheetWasOpen = prev.selectedAgentId !== null
            if (sheetOpen === sheetWasOpen) return
            const foreman = useForemanStore.getState()
            if (!sheetOpen) foreman.reclaimFromSheet()
            else if (foreman.open === true && foreman.funnel === 'companion') foreman.yieldToSheet()
        })
    }, [visible])

    return (
        // --board-inset: how far the card is set in from the screen edge, its padding plus its
        // border. The `fixed` layers on top (the orb) add it to land at the same distance from the
        // visible edge as the furniture, which is `absolute` inside the card.
        // `relative` carries the column's sheet under `md`. It is `absolute` and not `fixed`
        // precisely so the `overflow-hidden` below clips it: folded, it is translated under the
        // bottom of the screen, and a `fixed` one would escape the clipping by adding its scroll
        // height to the document.
        // --foreman-dock-track: the docked track's dragged width, capped to leave the board its
        // share when the screen shrinks. The dock handle rewrites --foreman-dock-w here during the
        // gesture.
        <div
            data-foreman-split
            style={{ '--foreman-dock-w': `${placement.dockWidth}px` } as CSSProperties}
            className={cn(
                'relative h-dvh w-full overflow-hidden p-0 md:p-2 bg-frame flex flex-col [--board-inset:0px] md:[--board-inset:9px]',
                // In the Simple view the list keeps the width dragged in SimpleWorkspace (--simple-list-w, written
                // here, plus the card's border) and the column takes the rest of the frame, its padding taken off.
                simple ? '[--simple-list-track:calc(var(--simple-list-w,288px)+2px)] [--foreman-dock-track:calc(100vw-1rem-var(--simple-list-track))]' : '[--foreman-dock-track:min(var(--foreman-dock-w),60vw)]'
            )}
        >
            {onboarded && <ProviderStatusBanner />}
            {onboarded && <MachineHealthBanner />}
            <div
                data-foreman-grid
                className={cn(
                    'grid flex-1 min-h-0 w-full grid-cols-1 grid-rows-[minmax(0,1fr)] duration-300 ease-in-out',
                    // Read from the hook rather than written `motion-reduce:md:transition-none`,
                    // whose two variants are only told apart by source order.
                    // In the Simple view the Chief of Staff takes the middle in place, as a coworker does (RER-356).
                    visible && (reduceMotion || simple ? 'md:transition-none' : 'md:transition-[grid-template-columns]'),
                    // Tracks, never a custom property: without `@property` a CSS variable is not
                    // interpolated and the column would jump instead of opening. Always three, one
                    // on each side of the board, so going from one dock to the other stays an
                    // interpolation. With the Foreman off there is only one: the base `grid-cols-1`
                    // holds the board alone.
                    visible &&
                        (docked === 'left'
                            ? 'md:grid-cols-[var(--foreman-dock-track)_minmax(0,1fr)_0px]'
                            : docked === 'right'
                              ? simple
                                  ? 'md:grid-cols-[0px_var(--simple-list-track)_var(--foreman-dock-track)]'
                                  : 'md:grid-cols-[0px_minmax(0,1fr)_var(--foreman-dock-track)]'
                              : 'md:grid-cols-[0px_minmax(0,1fr)_0px]')
                )}
            >
                {/* In the Simple view the Chief of Staff in the middle is the rest of this card: its right side is theirs. */}
                <div className={cn('min-w-0 bg-background md:rounded-3xl md:border md:border-border md:shadow overflow-hidden md:overflow-auto h-full', visible && 'md:col-start-2 md:row-start-1', simple && open && 'md:rounded-e-none')}>{children}</div>
                {/* Signing in to another account without reloading starts from a fresh column,
                    which re-reads that account's phase and conversation. */}
                {chiefOfStaff ? (
                    <div className={visible ? 'contents' : 'hidden'}>
                        <ForemanColumn key={accountSwitches} open={open} placement={placement} pinned={simple} />
                    </div>
                ) : (
                    <ForemanSurfaceSync key={accountSwitches} />
                )}
            </div>
            {visible && <ForemanDropPreview />}
            <AppBootCover />
        </div>
    )
}
