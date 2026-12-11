'use client'

import { usePrefersReducedMotion } from '../motion'
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react'

import { cn } from '../cn'
import { CoworkerPortrait } from '../inbox/CoworkerPortrait'
import { orbMood, useCoworkerPortraits, type PortraitIdentity } from '../inbox/coworker-portraits'
import { useOnScreen } from '../iso-grid/hooks/useOnScreen'

import { FOREMAN_BALL_FRAME, ForemanBall, foremanFacePose, foremanFaceRest } from './ForemanBall'
import type { ForemanFacing } from './foreman-face'
import { ORB_TUNING, approachTuning, type OrbTuning } from './orb-tuning'
import { useKitTranslations } from '../locale'

export type OrbActivity = 'idle' | 'listening' | 'thinking' | 'speaking'

// How far the eyes go, in the face's own units: enough to read a direction, never enough to leave
// the plate they sit on.
const LOOK_X = 3.6
const LOOK_Y = 2.2
const WANDER = 0.5

const DEGREES = Math.PI / 180
// How far the orb turns toward what it looks at.
const TURN_TO_X = 42 * DEGREES
const TURN_TO_Y = 24 * DEGREES
const NOD_RATE = 7
// While thinking the orb makes a full turn on itself, on entering the state and then every so often.
const SPIN_SECONDS = 0.7
const SPIN_EVERY = 5
// At rest and listening, the gaze and the rotation are slow: 15 and 30 frames per second are enough
// for the eye, and every write redraws the whole glass orb (RER-537). The header orb listens as long
// as the panel is open, which is all the time on the board.
const FRAME_MS: Partial<Record<OrbActivity, number>> = { idle: 1000 / 15, listening: 1000 / 30 }
// These rates land exactly on 2 or 4 frames of a 60 Hz screen, and the browser rounds the time it
// gives each frame: without this margin it often fell just short and the orb waited one more frame
// (20 and 13 frames per second instead of 30 and 15).
const FRAME_SLACK_MS = 4
// The longest gap counted between two frames when the orb follows every frame: beyond it the tab
// slept, and the orb would resume with a jump.
const MAX_GAP_MS = 40
const HALF_FRAME_MS = 1000 / 120
// Below this, the eyes and head are back in place: one more step would not show.
const SETTLED_LOOK = 0.05
const SETTLED_ANGLE = 1 * DEGREES

function easeInOut(progress: number) {
    return progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2
}

/** Where the orb looks: a direction normalised around its centre, -1…1 on each axis. */
export type OrbGaze = { x: number; y: number }

export type OrbProps = {
    state?: OrbActivity
    /** The orb's diameter: its shadow and bounce overflow this box. */
    size: number
    onClick?: () => void
    label?: string
    /** Freezes the orb. Two orbs coexist during a crossfade, only one may move. */
    paused?: boolean
    /**
     * What the orb looks at, read every frame: a ref rather than a value, to follow a pointer
     * without re-rendering. `null` gives the gaze back to its usual drift.
     */
    gaze?: RefObject<OrbGaze | null>
    /** Where the orb faces at rest: toward what it accompanies. */
    facing?: ForemanFacing
    className?: string
}

/**
 * The Foreman: an indigo glass orb, two round eyes on a dark plate. The four states never change the
 * shape or the material, only the rhythm of the bounce, the glint and the gaze.
 */
export function Orb(props: OrbProps) {
    const portraits = useCoworkerPortraits()
    return portraits?.chiefOfStaff ? <ChiefOfStaffPortrait {...props} identity={portraits.chiefOfStaff} /> : <GlassOrb {...props} />
}

// Where a white label workspace still names a Chief of Staff: its initials, never Rerun's orb.
function ChiefOfStaffPortrait({ state = 'idle', size, onClick, label, paused = false, className, identity }: OrbProps & { identity: PortraitIdentity }) {
    const t = useKitTranslations()
    const portrait = <CoworkerPortrait name={identity.name} imageUrl={identity.imageUrl} mood={orbMood(state)} size={size} animated={!paused} />
    if (!onClick) return <span className={cn('relative block rounded-full', className)} style={{ width: size, height: size }}>{portrait}</span>
    return (
        <button type="button" aria-label={label ?? t('foreman.orbLabel')} onClick={onClick} className={cn('relative block cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background', className)} style={{ width: size, height: size }}>
            {portrait}
        </button>
    )
}

function GlassOrb({ state = 'idle', size, onClick, label, paused = false, gaze, facing = 'left', className }: OrbProps) {
    const t = useKitTranslations()
    const reducedMotion = usePrefersReducedMotion()
    const rest = foremanFaceRest(facing)
    // State rather than a `useRef`: the root switches from `button` to `span` when `onClick` goes
    // away (the dock, once open), React remounts the whole subtree, and the `useOnScreen` observer
    // would stay on the old detached span. A new ref object per element reruns its effect.
    const [ball, setBall] = useState<HTMLSpanElement | null>(null)
    const ballRef = useMemo(() => ({ current: ball }), [ball])
    const eyesRef = useRef<SVGGElement>(null)
    const tuningRef = useRef<OrbTuning>({ ...ORB_TUNING[state] })
    const faceRef = useRef<SVGGElement>(null)
    const clockRef = useRef({ gaze: 0, lookX: 0, lookY: 0, turn: 0, nod: 0, yaw: rest.yaw, pitch: rest.pitch, spin: 1, spinSide: 1, nextSpin: 0, atRest: true })
    // Offscreen nobody sees its gaze drift: the loop stops writing. It used to run as long as the
    // page lived (two SVG `transform`s per frame, six screens away).
    const onScreen = useOnScreen(ballRef)
    const still = reducedMotion || paused || !onScreen

    // Nothing goes through a re-render: the loop only writes a `transform` on the eyes and the face.
    const step = (deltaMs: number) => {
        const dt = Math.min(deltaMs / 1000, 0.1)
        const tuning = tuningRef.current
        const clock = clockRef.current
        approachTuning(tuning, ORB_TUNING[state], dt)
        clock.gaze += dt * tuning.gazeRate

        // The gaze sweeps two incommensurable sinusoids: a single one would swing like a metronome,
        // which gives a loop away at once.
        const wander = (Math.sin(clock.gaze * 1.7) * 0.6 + Math.sin(clock.gaze * 4.3 + 1.1) * 0.4) * WANDER * tuning.gaze
        const lift = (Math.sin(clock.gaze * 1.1 + 2.3) * 0.5 + Math.sin(clock.gaze * 3.1) * 0.3) * WANDER * tuning.gaze * 0.55

        // A gaze set on something keeps a trace of drift, otherwise the eyes freeze like a doll's; it
        // goes there and back smoothly instead of jumping.
        const target = gaze?.current ?? null
        const ease = 1 - Math.exp(-dt * 9)
        clock.lookX += ((target ? target.x * LOOK_X : 0) - clock.lookX) * ease
        clock.lookY += ((target ? target.y * LOOK_Y : 0) - clock.lookY) * ease
        const drift = target ? 0.3 : 1
        eyesRef.current?.setAttribute('transform', `translate(${(wander * drift + clock.lookX).toFixed(3)} ${(lift * drift + clock.lookY).toFixed(3)})`)

        // The head follows the eyes a beat late: the whole orb pivots while the glints stay put, which
        // makes it read as a sphere.
        clock.turn += dt * tuning.turnRate
        clock.nod += dt * NOD_RATE
        const headEase = 1 - Math.exp(-dt * 6)
        clock.yaw += ((target ? target.x * TURN_TO_X : rest.yaw) - clock.yaw) * headEase
        clock.pitch += ((target ? -target.y * TURN_TO_Y : rest.pitch) - clock.pitch) * headEase
        const sweep = (Math.sin(clock.turn * 1.3) * 0.65 + Math.sin(clock.turn * 2.9 + 0.7) * 0.35) * tuning.turn * DEGREES
        const tilt = (Math.sin(clock.turn * 0.9 + 1.9) * 0.6 + Math.sin(clock.turn * 2.3) * 0.4) * tuning.turn * 0.38 * DEGREES

        if (state === 'thinking') {
            clock.nextSpin -= dt
            if (clock.nextSpin <= 0 && clock.spin >= 1) {
                clock.spin = 0
                clock.spinSide = -clock.spinSide
                clock.nextSpin = SPIN_EVERY * (0.8 + Math.random() * 0.4)
            }
        } else {
            clock.nextSpin = 0
        }
        clock.spin = Math.min(1, clock.spin + dt / SPIN_SECONDS)
        const spin = clock.spin < 1 ? easeInOut(clock.spin) * 2 * Math.PI * clock.spinSide : 0

        const yaw = clock.yaw + sweep * drift + spin
        const pitch = clock.pitch + tilt * drift + Math.sin(clock.nod) * tuning.nod * DEGREES
        faceRef.current?.setAttribute('transform', foremanFacePose(yaw, pitch))
        clock.atRest = false
    }
    // A turn begun while thinking, or a head coming back from what it was looking at, finishes at
    // full rate: at 15 frames per second it would take a few jumps.
    const settled = () => {
        const clock = clockRef.current
        return (
            clock.spin >= 1 &&
            Math.abs(clock.lookX) < SETTLED_LOOK &&
            Math.abs(clock.lookY) < SETTLED_LOOK &&
            Math.abs(clock.yaw - rest.yaw) < SETTLED_ANGLE &&
            Math.abs(clock.pitch - rest.pitch) < SETTLED_ANGLE
        )
    }
    const frameMs = () => (gaze?.current || !settled() ? 0 : (FRAME_MS[state] ?? 0))
    const stepRef = useRef(step)
    const restRef = useRef(rest)
    const frameMsRef = useRef(frameMs)
    useEffect(() => {
        stepRef.current = step
        restRef.current = rest
        frameMsRef.current = frameMs
    })

    // Its own loop rather than motion's `useAnimationFrame`: that one stays registered while the orb
    // is mounted, and a frozen, hidden or offscreen orb still made the browser produce a frame per
    // screen refresh. This one really stops. Same time step as motion: 1/60 s on the first frame,
    // then the real gap clamped between 1 and 40 ms. At rest or listening, settled and with nothing
    // to follow, it only advances the orb at the `FRAME_MS` rate, from the time accumulated since,
    // and sleeps between steps: every `requestAnimationFrame` makes the browser produce a frame, and
    // asking for one at every refresh to draw only one in four kept the board's main thread busy at
    // rest (RER-766). The wake-up lands half a frame before the next step, earlier when the timer
    // fired too late for the targeted frame (busy main thread, Windows timers).
    useEffect(() => {
        if (still) return
        let frame = 0
        let wake: ReturnType<typeof setTimeout> | undefined
        let last: number | null = null
        let waited = 0
        let margin = HALF_FRAME_MS
        let woke = false
        const loop = (time: number) => {
            const pace = frameMsRef.current()
            const gap = last === null ? 1000 / 60 : time - last
            if (woke && pace > 0) {
                if (gap > pace + FRAME_SLACK_MS) margin = Math.min(margin + HALF_FRAME_MS, pace / 2)
                else if (gap < pace - FRAME_SLACK_MS) margin = Math.max(margin - 1, HALF_FRAME_MS)
            }
            woke = false
            waited += last === null ? gap : Math.max(Math.min(gap, Math.max(MAX_GAP_MS, pace + FRAME_SLACK_MS)), 1)
            last = time
            if (waited < pace - FRAME_SLACK_MS) {
                frame = requestAnimationFrame(loop)
                return
            }
            stepRef.current(waited)
            waited = 0
            const next = frameMsRef.current()
            if (next <= 0) {
                frame = requestAnimationFrame(loop)
                return
            }
            wake = setTimeout(() => {
                woke = true
                frame = requestAnimationFrame(loop)
            }, next - margin)
        }
        frame = requestAnimationFrame(loop)
        return () => {
            clearTimeout(wake)
            cancelAnimationFrame(frame)
            // An orb frozen mid-turn would be left without a face.
            if (clockRef.current.atRest) return
            const rest = restRef.current
            faceRef.current?.setAttribute('transform', foremanFacePose(rest.yaw, rest.pitch))
            clockRef.current.atRest = true
        }
    }, [still])

    const Root = onClick ? 'button' : 'span'
    const inset = -size * FOREMAN_BALL_FRAME.inset

    return (
        <Root
            {...(onClick ? { type: 'button' as const, 'aria-label': label ?? t('foreman.orbLabel'), onClick } : { 'aria-hidden': true })}
            className={cn(
                'relative block rounded-full',
                onClick && 'cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                className
            )}
            style={{ width: size, height: size }}
        >
            <span ref={setBall} className="pointer-events-none absolute flex" style={{ left: inset, top: inset }}>
                <ForemanBall material="glass" face="plate" eyes="round" scale={FOREMAN_BALL_FRAME.scale} size={size} state={state} animated={!paused} facing={facing} eyesRef={eyesRef} faceRef={faceRef} />
            </span>
        </Root>
    )
}
