'use client'

import { AnimatePresence, animate, motion, useMotionValue } from 'motion/react'
import { usePrefersReducedMotion } from '@rerun/ui/motion'
import { useTranslations } from 'next-intl'
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CHROME_SIZE } from '@rerun/ui/chrome'
import type { OrbGaze } from '@rerun/ui/foreman'
import { useResolvedIsMobile } from '@rerun/ui/primitives/use-is-mobile'

import { Orb } from '@/components/foreman/Orb'
import { PARKED_ORB_SIZE, PARKED_ORB_SIZE_MOBILE } from '@/components/foreman/constants'
import { ForemanDockPill, type ForemanDockPillMode } from '@/components/foreman/dock/ForemanDockPill'
import { ForemanNudge } from '@/components/foreman/dock/ForemanNudge'
import { ForemanReplyBubble } from '@/components/foreman/dock/ForemanReplyBubble'
import { useForemanVoice } from '@/components/foreman/dock/useForemanVoice'
import { TooltipLabeled } from '@/components/ui/tooltip'
import { useModKeyLabel } from '@/hooks/useModKeyLabel'
import { hitlKindOf } from '@/lib/chat-hitl'
import { summarizePendingHitl } from '@/lib/chat/hitl-cue'
import { foremanNudge } from '@/lib/foreman/dock-feed'
import { type ForemanCorner, loadForemanOrbCorner, rememberForemanOrbCorner, resolveCorner } from '@/lib/foreman-layout'
import { useUiDirection } from '@rerun/ui/locale'
import { FOREMAN_COLUMN_QUERY } from '@/lib/foreman-open'
import { cn } from '@/lib/utils'
import { useBoardCoverStore } from '@/stores/board-cover.store'
import { useControlCenterStore } from '@/stores/control-center.store'
import { foremanOrbState, selectForemanOpen, useForemanStore } from '@/stores/foreman.store'
import { useForemanVisible } from '@/components/foreman/useForemanVisible'
import { useSession } from '@/supabase/session/SessionProvider'
import { useForemanName } from '@/hooks/useForemanName'

// `fixed` and not `absolute`: the orb belongs to no frame, it sits on the viewport. That frees it from
// the `overflow-hidden` that clipped its halo. The price of `fixed` is adding by hand how far the card
// is inset from the screen edge (--board-inset, published by BoardChatSplit): without it the orb would
// sit 9px closer to the corner than the bottom bar and the Help button, which live in the card. Under
// `md` that inset is 0 and the calc falls back to the line of the rest of the furniture. Three corners
// are already held: bottom left, the orb sits right of the BoardCornerActions row (its published width
// plus a gap) and publishes its own place (--board-corner-orb) so the bottom bar goes around it; top
// left, under the workspace switcher; top right, left of the board's zoom pill. Taller than the pills,
// it shares their axis: placed in a row, it overhangs as much above as below (--orb-overhang), instead
// of aligning by the edge.
const CORNER_CLASSES: Record<ForemanCorner, string> = {
    'top-left': 'top-[calc(var(--chrome-top)+var(--chrome-size)+var(--chrome-gap)+var(--board-inset,0px))] start-[calc(var(--chrome-edge)+var(--board-inset,0px))]',
    'top-right': 'top-[calc(var(--chrome-top)-var(--orb-overhang)+var(--board-inset,0px))] end-[calc(var(--chrome-edge)+var(--chrome-size)+var(--chrome-gap)+var(--board-inset,0px))]',
    'bottom-left':
        'bottom-[calc(var(--chrome-edge)-var(--orb-overhang)+var(--board-inset,0px)+var(--chrome-bottom-inset))] start-[calc(var(--chrome-edge)+var(--board-corner-width,var(--chrome-size))+var(--chrome-gap)+var(--board-inset,0px))]',
    'bottom-right': 'bottom-[calc(var(--chrome-edge)-var(--orb-overhang)+var(--board-inset,0px)+var(--chrome-bottom-inset))] end-[calc(var(--chrome-edge)+var(--board-inset,0px))]',
}

// Under it the pill would run into the bar at the bottom of the board, which moves right of the
// bottom-left corner when the board cannot centre it: the Foreman stays the ball it was.
const PILL_TOO_NARROW_QUERY = '(max-width: 1279.98px)'

export function ForemanDock() {
    const open = useForemanStore(selectForemanOpen)
    const activity = useForemanStore(state => state.activity)
    const toggle = useForemanStore(state => state.toggle)
    const reducedMotion = usePrefersReducedMotion()
    const placement = useForemanStore(state => state.placement)
    const [orbCorner, setOrbCorner] = useState<ForemanCorner>(loadForemanOrbCorner)
    const x = useMotionValue(0)
    const y = useMotionValue(0)
    const slotRef = useRef<HTMLDivElement>(null)
    const orbRef = useRef<HTMLDivElement>(null)
    const draggedRef = useRef(false)
    const landingFromRef = useRef<DOMRect | null>(null)
    const [dragging, setDragging] = useState(false)
    const foremanVisible = useForemanVisible()
    const assistantReady = useForemanStore(state => state.funnel === 'companion') && foremanVisible
    const centerOpen = useControlCenterStore(state => state.open)
    const { workspace } = useSession()
    const mod = useModKeyLabel()
    const t = useTranslations('foreman.dock')
    const foremanName = useForemanName()

    // `size` drives the svg box and the size of the eyes, so no responsive class can do it for us. The
    // `resolved` variant renders `null` until the media query has been read on the client: without it a
    // phone would show the orb at 56px for a frame.
    const isMobile = useResolvedIsMobile(FOREMAN_COLUMN_QUERY)
    const boardCovered = useBoardCoverStore(s => s.covers > 0)
    const tooNarrow = useResolvedIsMobile(PILL_TOO_NARROW_QUERY)
    // Floating window and orb are one: closed, the window folds into the orb in its corner. Under `md`
    // the window never floats, and the orb keeps its own corner there.
    const floatCorner = isMobile === false && placement?.mode === 'float' ? placement.corner : null
    const corner = floatCorner ?? orbCorner
    const direction = useUiDirection()
    // The corner reads like the page: its "left" is the right of the screen in Arabic or Hebrew.
    const onScreenLeft = corner.endsWith('left') === (direction === 'ltr')

    // The orb's own corner follows the window, otherwise docking then closing would send it back to a
    // stale corner.
    const [followedFloatCorner, setFollowedFloatCorner] = useState(floatCorner)
    if (floatCorner !== followedFloatCorner) {
        setFollowedFloatCorner(floatCorner)
        if (floatCorner) setOrbCorner(floatCorner)
    }
    useEffect(() => {
        if (floatCorner) rememberForemanOrbCorner(floatCorner)
    }, [floatCorner])

    // The released orb jumps to its new corner, then the path replays from where the finger left it:
    // the end-of-drag translation becomes the starting point of a return to zero.
    useLayoutEffect(() => {
        const from = landingFromRef.current
        const slot = slotRef.current
        if (!from || !slot) return
        landingFromRef.current = null
        if (reducedMotion) {
            x.set(0)
            y.set(0)
            return
        }
        // Measured on the housing, which the translation does not move: a motion value is written to
        // the DOM only on the next frame, so the orb itself would still be at the old place.
        const to = slot.getBoundingClientRect()
        x.set(from.left - to.left)
        y.set(from.top - to.top)
        const transition = { type: 'spring', stiffness: 500, damping: 38 } as const
        const controls = [animate(x, 0, transition), animate(y, 0, transition)]
        return () => controls.forEach(control => control.stop())
    }, [corner, x, y, reducedMotion])

    // The pill is the Foreman's composer while its column is closed: what is typed or said in it
    // leaves from here, the run shows in it and the answer above it. The control center anchors to
    // the ball and a drag carries it away, so the pill steps aside for both without going away.
    const pillAvailable = isMobile === false && tooNarrow === false && assistantReady && !!workspace && !open
    const pillVisible = pillAvailable && !centerOpen && !dragging
    const setPillAvailable = useForemanStore(state => state.setPillAvailable)
    useEffect(() => {
        setPillAvailable(pillAvailable)
        return () => setPillAvailable(false)
    }, [pillAvailable, setPillAvailable])

    const dock = useForemanStore(state => state.dock)
    const sending = useForemanStore(state => state.pendingPrompt !== null)
    const working = dock.busy || sending
    const voice = useForemanVoice(pillVisible && !working)
    const pillMode: ForemanDockPillMode = voice.status !== 'idle' ? { kind: 'voice', phase: voice.status, stream: voice.stream } : working ? { kind: 'ticker', label: dock.label } : { kind: 'field' }

    // ⌘K, or Ctrl tapped twice. A request made while the column is open is the column's; one made
    // while the control center covers the pill waits for it to come back.
    const inputRef = useRef<HTMLInputElement>(null)
    const focusRequest = useForemanStore(state => state.composerFocusRequest)
    const handledFocusRequest = useRef(focusRequest)
    useEffect(() => {
        if (handledFocusRequest.current === focusRequest) return
        if (open) handledFocusRequest.current = focusRequest
        if (!pillVisible) return
        handledFocusRequest.current = focusRequest
        inputRef.current?.focus()
    }, [focusRequest, open, pillVisible])

    const tHitlCue = useTranslations('chat.hitlCue')
    const nudge = useMemo(() => {
        if (!dock.pending) return null
        const kind = hitlKindOf(dock.pending.toolName)
        return foremanNudge(dock.pending, kind ? summarizePendingHitl(kind, (dock.pending.input ?? {}) as Record<string, unknown>, tHitlCue).label : '')
    }, [dock.pending, tHitlCue])
    const [laterNudgeId, setLaterNudgeId] = useState<string | null>(null)
    const reply = dock.failed ? { id: 'failed', text: t('failedReply') } : dock.reply
    const [dismissedReplyId, setDismissedReplyId] = useState<string | null>(null)
    // The next turn's failure is a new one, even though every failure reads the same.
    if (working && dismissedReplyId !== null) setDismissedReplyId(null)
    const shownNudge = pillVisible && nudge && nudge.id !== laterNudgeId ? nudge : null
    const shownReply = pillVisible && !nudge && reply && reply.id !== dismissedReplyId ? reply : null
    const bubbleShown = shownNudge !== null || shownReply !== null

    // The ball looks at the card it holds up, towards the screen and away from its own edge.
    const gaze = useRef<OrbGaze | null>(null)
    useEffect(() => {
        gaze.current = bubbleShown ? { x: onScreenLeft ? 0.5 : -0.5, y: corner.startsWith('bottom') ? -1 : 1 } : null
    }, [bubbleShown, corner, onScreenLeft])

    const size = isMobile ? PARKED_ORB_SIZE_MOBILE : PARKED_ORB_SIZE

    // Parked in the bottom-left corner, the ball (or the pill it grows into) sits where the bar at
    // the bottom of the board lands once the board cannot centre it: it publishes its place, the way
    // the corner row publishes its width. Column open, the ball is faded out and takes no room.
    const pillRef = useRef<HTMLDivElement>(null)
    const parkedBottomLeft = isMobile !== null && !open && corner === 'bottom-left'
    useEffect(() => {
        if (!parkedBottomLeft) return
        const root = document.documentElement
        const pill = pillRef.current
        const publish = () => {
            const taken = Math.max(size, pillVisible && pill ? pill.offsetWidth : 0)
            root.style.setProperty('--board-corner-orb', `calc(${taken}px + var(--chrome-gap))`)
        }
        publish()
        const observer = new ResizeObserver(publish)
        if (pill && pillVisible) observer.observe(pill)
        return () => {
            observer.disconnect()
            root.style.removeProperty('--board-corner-orb')
        }
    }, [parkedBottomLeft, size, pillVisible])

    if (isMobile === null) return null

    const orbState = voice.status === 'listening' || bubbleShown ? 'listening' : foremanOrbState({ open, activity })

    // What the control center itself asks for before it anchors to the orb, minus the phone, which
    // has no ⌘F to announce.
    const announcesShortcut = !isMobile && assistantReady && !!workspace && !open && !centerOpen && !dragging

    const handleDragEnd = (_event: PointerEvent | MouseEvent | TouchEvent, info: { point: { x: number; y: number } }) => {
        setDragging(false)
        const next = resolveCorner({ x: info.point.x - window.scrollX, y: info.point.y - window.scrollY }, { width: window.innerWidth, height: window.innerHeight }, direction)
        landingFromRef.current = orbRef.current?.getBoundingClientRect() ?? null
        rememberForemanOrbCorner(next)
        if (next === corner) {
            // Same corner: no render will re-run the effect, so the return plays here.
            landingFromRef.current = null
            const transition = reducedMotion ? { duration: 0 } : ({ type: 'spring', stiffness: 500, damping: 38 } as const)
            animate(x, 0, transition)
            animate(y, 0, transition)
            return
        }
        setOrbCorner(next)
        if (floatCorner && placement?.mode === 'float') useForemanStore.getState().setPlacement({ ...placement, corner: next })
    }

    return (
        // z-40, the level of the board furniture (bottom bar, Help, switchers): the orb is part of it,
        // so the side panels (z-50) sit over it instead of passing under.
        <div ref={slotRef} data-foreman-orb style={{ width: size, height: size, '--orb-overhang': `${(size - CHROME_SIZE) / 2}px` } as CSSProperties} className={cn('pointer-events-none fixed z-40', CORNER_CLASSES[corner])}>
            {/* The corner is under the panel once it is open: the orb does not stay there, it goes
                back to the head of the column (ForemanHeader). A fade, not a flight: two svg
                instances cost less than tracking a target that moves with the composer. Closed, it
                can be dragged: released, it snaps to the nearest corner. */}
            <ForemanDockPill
                ref={pillRef}
                side={corner.endsWith('left') ? 'left' : 'right'}
                mode={pillMode}
                tone={nudge ? 'orange' : dock.failed ? 'red' : undefined}
                hidden={!pillVisible}
                mod={mod}
                inputRef={inputRef}
                onSubmit={text => useForemanStore.getState().sendToForeman(text)}
                onEngage={() => useForemanStore.getState().engage()}
            />
            <motion.div
                ref={orbRef}
                className={cn('relative block', !open && 'pointer-events-auto touch-none')}
                style={{ x, y }}
                drag={!open}
                dragMomentum={false}
                onPointerDownCapture={() => {
                    draggedRef.current = false
                }}
                onDragStart={() => {
                    draggedRef.current = true
                    setDragging(true)
                }}
                onDragEnd={handleDragEnd}
                animate={{ opacity: open ? 0 : 1, scale: open ? 0.7 : 1 }}
                transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: 'easeOut' }}
            >
                <TooltipLabeled
                    side={corner.startsWith('bottom') ? 'top' : 'bottom'}
                    hidden={!announcesShortcut}
                    label={t.rich('tooltip', { ...foremanName, shortcut: `${mod}F`, key: chunks => <span className="opacity-60">{chunks}</span> })}
                >
                    <span className="block">
                        <Orb
                            size={size}
                            state={orbState}
                            gaze={gaze}
                            paused={open || (isMobile && boardCovered)}
                            facing={onScreenLeft ? 'right' : 'left'}
                            onClick={
                                open
                                    ? undefined
                                    : () => {
                                          // The click that follows a drag is only the end of the
                                          // gesture.
                                          if (draggedRef.current) {
                                              draggedRef.current = false
                                              return
                                          }
                                          toggle()
                                      }
                            }
                        />
                    </span>
                </TooltipLabeled>
                {/* A question put off with "Later" is still waiting: the ball keeps its mark. */}
                {nudge && !shownNudge && !open && (
                    <span aria-hidden className={cn('pointer-events-none absolute -top-1 flex size-5 items-center justify-center rounded-full bg-warning text-[11px] leading-none font-bold text-black ring-2 ring-background', corner.endsWith('left') ? '-end-1' : '-start-1')}>
                        ?
                    </span>
                )}
            </motion.div>
            <AnimatePresence>
                {shownNudge ? (
                    <ForemanNudge key={shownNudge.id} corner={corner} nudge={shownNudge} onOpen={toggle} onLater={() => setLaterNudgeId(shownNudge.id)} />
                ) : shownReply ? (
                    <ForemanReplyBubble key={shownReply.id} corner={corner} text={shownReply.text} failed={dock.failed} onOpen={toggle} onDismiss={() => setDismissedReplyId(shownReply.id)} />
                ) : null}
            </AnimatePresence>
        </div>
    )
}
