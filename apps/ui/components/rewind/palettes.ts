import { hexContrast } from '@rerun/contracts'
import type { CSSProperties } from 'react'

import type { RewindSlideId } from './slide-ids'

// The colours of one chapter of the story. `back` fills the frame and decides the ink; `front` and
// `accent` are what moves on it. `energy` (0 to 1) is how lively the stage is on that chapter.
export type RewindPalette = { back: string; front: string; accent: string; energy: number }

export type RewindPaletteSet = Record<RewindSlideId, RewindPalette>

// Hand-picked, one hue per chapter, all on deep backs except the persona's reveal: the story moves
// through colours the way a day goes by, without ever flashing.
export const WRAPPED_PALETTES: RewindPaletteSet = {
    intro: { back: '#0b0820', front: '#5b3dff', accent: '#ff6ad5', energy: 0.7 },
    hours: { back: '#1a0b05', front: '#ff7a1a', accent: '#ffd166', energy: 0.5 },
    night: { back: '#050a1f', front: '#2b6bff', accent: '#7cf0ff', energy: 0.3 },
    mvp: { back: '#0d0a02', front: '#ffb800', accent: '#fff1b8', energy: 0.6 },
    marathon: { back: '#04140c', front: '#1ed760', accent: '#d4ff3f', energy: 0.9 },
    apps: { back: '#1a0614', front: '#ff3d8b', accent: '#ffa3c7', energy: 0.6 },
    reading: { back: '#031413', front: '#00c2a8', accent: '#a6fff2', energy: 0.4 },
    memory: { back: '#0e0b16', front: '#8f7aff', accent: '#e6dcff', energy: 0.2 },
    persona: { back: '#e8ff4a', front: '#ff3dc8', accent: '#3a1cff', energy: 1 },
    share: { back: '#0b0820', front: '#5b3dff', accent: '#ff6ad5', energy: 0.6 },
}

// Hue turns from the brand, chapter by chapter: a white label workspace gets the same rhythm of
// colours, born from its own.
const BRAND_TURNS: Record<RewindSlideId, number> = {
    intro: 0,
    hours: 150,
    night: -30,
    mvp: 170,
    marathon: 110,
    apps: 60,
    reading: -90,
    memory: 20,
    persona: 190,
    share: 0,
}

export function brandPalettes(brand: string): RewindPaletteSet {
    const [hue] = hexToHsl(brand)
    const entries = (Object.keys(BRAND_TURNS) as RewindSlideId[]).map(id => {
        const turn = hue + BRAND_TURNS[id]
        const palette: RewindPalette = {
            back: hslToHex(turn, 0.55, 0.07),
            front: hslToHex(turn, 0.88, 0.58),
            accent: hslToHex(turn + 35, 0.95, 0.76),
            energy: WRAPPED_PALETTES[id].energy,
        }
        return [id, palette] as const
    })
    return Object.fromEntries(entries) as RewindPaletteSet
}

const DARK_INK = '#0b0b10'
const LIGHT_INK = '#ffffff'

// White or near black, whichever reads better on the back: contrast is decided, never hoped for.
function inkOn(back: string): { ink: string; plate: string } {
    const dark = hexContrast(back, DARK_INK) > hexContrast(back, LIGHT_INK)
    return dark ? { ink: DARK_INK, plate: '#ffffff' } : { ink: LIGHT_INK, plate: '#000000' }
}

export function rgbOf(hex: string): [number, number, number] {
    const clean = hex.replace('#', '')
    return [0, 2, 4].map(offset => parseInt(clean.slice(offset, offset + 2), 16)) as [number, number, number]
}

export function hexOf([r, g, b]: [number, number, number]): string {
    return `#${[r, g, b].map(channel => Math.round(Math.max(0, Math.min(255, channel))).toString(16).padStart(2, '0')).join('')}`
}

function hexToHsl(hex: string): [number, number, number] {
    const [r, g, b] = rgbOf(hex).map(channel => channel / 255)
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const light = (max + min) / 2
    if (max === min) return [0, 0, light]
    const delta = max - min
    const saturation = light > 0.5 ? delta / (2 - max - min) : delta / (max + min)
    const hue = max === r ? (g - b) / delta + (g < b ? 6 : 0) : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
    return [hue * 60, saturation, light]
}

function hslToHex(hue: number, saturation: number, light: number): string {
    const h = (((hue % 360) + 360) % 360) / 360
    const q = light < 0.5 ? light * (1 + saturation) : light + saturation - light * saturation
    const p = 2 * light - q
    const channel = (t: number) => {
        const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t
        if (x < 1 / 6) return p + (q - p) * 6 * x
        if (x < 1 / 2) return q
        if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
        return p
    }
    return hexOf([channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255])
}

// The colours the slides read from CSS: ink for text, plate for the flats under small text, accent
// for what is highlighted. They follow the stage from one chapter to the next.
export function rewindInkStyle(palette: RewindPalette): CSSProperties {
    const { ink, plate } = inkOn(palette.back)
    return { '--rw-ink': ink, '--rw-plate': plate, '--rw-accent': palette.accent } as CSSProperties
}
