'use client'

import { MeshGradient } from '@paper-design/shaders-react'
import { usePrefersReducedMotion } from '@rerun/ui/motion'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { cn } from '@/lib/utils'

import { hexOf, rgbOf, type RewindPalette } from './palettes'

const TWEEN_MS = 1400
const MAX_PIXELS = 1600 * 1600
// Each chapter turns and slides the stage a little: the story travels through one world instead
// of cutting between pictures.
const TURN_PER_CHAPTER = 24

type Rgb = [number, number, number]
type StageFrame = { back: Rgb; front: Rgb; accent: Rgb; energy: number; position: number; kick: number }

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const mix = (a: number, b: number, t: number) => a + (b - a) * t

function frameOf(palette: RewindPalette, position: number): StageFrame {
    return { back: rgbOf(palette.back), front: rgbOf(palette.front), accent: rgbOf(palette.accent), energy: palette.energy, position, kick: 0 }
}

// Glides from where the stage is to the next chapter, with a burst of speed in the middle of the
// move: the change of slide is felt in the motion, never as a cut.
function useStageTween(palette: RewindPalette, position: number, still: boolean): StageFrame {
    const [frame, setFrame] = useState(() => frameOf(palette, position))
    const current = useRef(frame)
    const key = `${palette.back}${palette.front}${palette.accent}${palette.energy}:${position}`

    useEffect(() => {
        const target = frameOf(palette, position)
        if (still) {
            current.current = target
            return
        }
        const from = current.current
        const startedAt = performance.now()
        let request = 0
        const step = (now: number) => {
            const t = Math.min(1, (now - startedAt) / TWEEN_MS)
            const eased = easeInOut(t)
            const next: StageFrame = {
                back: mixRgb(from.back, target.back, eased),
                front: mixRgb(from.front, target.front, eased),
                accent: mixRgb(from.accent, target.accent, eased),
                energy: mix(from.energy, target.energy, eased),
                position: mix(from.position, target.position, eased),
                kick: Math.sin(Math.PI * t),
            }
            current.current = next
            setFrame(next)
            if (t < 1) request = requestAnimationFrame(step)
        }
        request = requestAnimationFrame(step)
        return () => cancelAnimationFrame(request)
        // The key holds every value the move depends on.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, still])

    return still ? frameOf(palette, position) : frame
}

let webGl: boolean | null = null
const drawsWebGl = () => (webGl ??= document.createElement('canvas').getContext('webgl2') !== null)
const noChange = () => () => {}

type RewindStageProps = {
    palette: RewindPalette
    // The slide's place in the story: where the stage is turned to.
    position?: number
    className?: string
}

export function RewindStage({ palette, position = 0, className }: RewindStageProps) {
    const still = usePrefersReducedMotion()
    const frame = useStageTween(palette, position, still)
    // False on the server, which has no canvas, so the first client render matches it.
    const drawn = useSyncExternalStore(noChange, drawsWebGl, () => false)

    const back = hexOf(frame.back)
    const front = hexOf(frame.front)
    const shared = {
        className: 'absolute inset-0',
        minPixelRatio: 1,
        maxPixelCount: MAX_PIXELS,
        speed: still ? 0 : (0.2 + frame.energy * 0.6) * (1 + frame.kick * 2.5),
        rotation: frame.position * TURN_PER_CHAPTER,
        offsetX: Math.sin(frame.position * 1.3) * 0.12,
        offsetY: Math.cos(frame.position * 0.9) * 0.1,
    }

    return (
        <div aria-hidden className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)} style={{ backgroundColor: back }}>
            {drawn && (
                <MeshGradient
                    {...shared}
                    colors={[back, front, back, hexOf(mixRgb(frame.back, frame.accent, 0.35))]}
                    distortion={0.5 + frame.energy * 0.4}
                    swirl={0.15 + frame.energy * 0.45 + frame.kick * 0.3}
                    grainMixer={0.2}
                    grainOverlay={0.12}
                />
            )}
        </div>
    )
}
