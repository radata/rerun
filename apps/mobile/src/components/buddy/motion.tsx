import { createContext, use, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { interpolate, useAnimatedReaction, useDerivedValue, useFrameCallback, useReducedMotion, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

// One clock for every buddy on screen, in seconds. Each buddy reads it with its own offset, so a
// list of them never bobs nor blinks in step. `read` signs a reader up and returns its way out.
type ClockValue = { seconds: SharedValue<number>; read: () => () => void }
const Clock = createContext<ClockValue | null>(null)

// A buddy moves 60 times a second at most: on a 120 Hz screen the frame in between is one nobody
// sees, and it costs as much as the other.
const TICK_SECONDS = 1 / 60
const TICK_SLACK = 0.002

// The clock runs only while something in sight reads it: a frame callback left running for nobody
// kept the UI thread busy on every screen of the app (RER-982).
// `resting`: true while the buddies under this clock are out of sight (a screen covered by another):
// the clock stops, though a frozen screen keeps its readers signed up.
export function BuddyClock({ children, resting }: { children: ReactNode; resting?: SharedValue<boolean> }) {
    const seconds = useSharedValue(0)
    const reducedMotion = useReducedMotion()
    const readers = useRef(0)
    const restingNow = useRef(false)
    // The frame's own timestamp, not its time since the first frame: a callback stopped and started
    // again counts that one from zero, and the clock would hold still until it caught up. `resting` is
    // read here too, so the clock stands still from the very frame the screen is covered.
    const frameCallback = useFrameCallback(frame => {
        if (resting?.value) return
        const now = frame.timestamp / 1000
        if (now - seconds.value < TICK_SECONDS - TICK_SLACK) return
        seconds.value = now
    }, false)
    const sync = useCallback(() => frameCallback.setActive(readers.current > 0 && !restingNow.current), [frameCallback])
    const rest = useCallback(
        (now: boolean) => {
            restingNow.current = now
            sync()
        },
        [sync]
    )
    useAnimatedReaction(
        () => resting?.value ?? false,
        (now, before) => {
            if (now !== before) scheduleOnRN(rest, now)
        }
    )
    const clock = useMemo<ClockValue>(
        () => ({
            seconds,
            read: () => {
                readers.current += 1
                if (readers.current === 1) sync()
                return () => {
                    readers.current -= 1
                    if (readers.current === 0) sync()
                }
            },
        }),
        [seconds, sync]
    )
    return <Clock value={reducedMotion ? null : clock}>{children}</Clock>
}

// The clock, for whatever moves with the buddies and stops with them, held only while `active`: null
// when nothing moves, and the clock keeps running for as long as one reader holds it.
export function useBuddyClock(active: boolean) {
    const clock = use(Clock)
    const held = active ? clock : null
    useEffect(() => held?.read(), [held])
    return held?.seconds ?? null
}

export type BuddyMotion = { kind: 'bob' | 'shudder' | null; offset: number; blinkOffset: number }

// The web keyframes iso-buddy-bob-wall and iso-buddy-shudder-wall: how tall the walls stand, the
// top riding on them.
const BOB = { period: 1.2, at: [0, 0.35, 0.62, 0.78, 1], stretch: [1, 1.2, 0.92, 1.02, 1] }
const SHUDDER = { period: 2.4, at: [0, 0.6, 0.66, 0.72, 0.78, 0.84, 1], stretch: [1, 1, 0.9, 1.06, 0.95, 1.02, 1] }
const BLINK = { period: 4.6, at: [0, 0.92, 0.95, 1], scale: [1, 1, 0.08, 1] }
const SWEEP_PERIOD = 2.6

// Each of these is a value read off the clock, for a view to move by its transform. A value that
// stands still is not handed the clock at all: holding it would run its worklet on every frame. One
// that keeps its value between two frames wakes nothing that reads it.

// How tall the walls stand, 1 at rest.
export function useStretch(motion: BuddyMotion | null) {
    const keys = motion?.kind === 'bob' ? BOB : motion?.kind === 'shudder' ? SHUDDER : null
    const offset = motion?.offset ?? 0
    const ticking = useBuddyClock(keys !== null)
    return useDerivedValue(() => {
        if (!ticking || !keys) return 1
        const phase = ((ticking.value + offset) % keys.period) / keys.period
        return interpolate(phase, keys.at, keys.stretch)
    })
}

// How open the eyes stand, 1 until they blink: `offset` keeps two faces from blinking together, null
// holds them open.
export function useBlinkScale(offset: number | null) {
    const ticking = useBuddyClock(offset !== null)
    return useDerivedValue(() => {
        if (!ticking || offset === null) return 1
        const phase = ((ticking.value + offset) % BLINK.period) / BLINK.period
        return interpolate(phase, BLINK.at, BLINK.scale)
    })
}

// How far the band of light has crossed the top of a buddy at work, from 0 to 1.
export function useSweep(working: boolean) {
    const ticking = useBuddyClock(working)
    return useDerivedValue(() => {
        if (!ticking) return 0
        const phase = (ticking.value % SWEEP_PERIOD) / SWEEP_PERIOD
        return phase < 0.5 ? 2 * phase * phase : 1 - (-2 * phase + 2) ** 2 / 2
    })
}
