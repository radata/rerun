import type { MachineTransitionReading, MachineTransitionView } from '@rerun/contracts'

// Past this share of the time it took last time, the estimate says nothing any more: "within minutes".
const OVERRUN_SHARE = 1.5
// The bar never fills while the machine is still away.
const MAX_PROGRESS = 0.95

export function transitionView(reading: MachineTransitionReading, now: Date = new Date()): MachineTransitionView {
    const unknown = { kind: reading.kind, minutesLeft: null, progress: null }
    if (!reading.startedAt || !reading.expectedMs || reading.expectedMs <= 0) return unknown
    const elapsedMs = Math.max(0, now.getTime() - new Date(reading.startedAt).getTime())
    if (elapsedMs > reading.expectedMs * OVERRUN_SHARE) return unknown
    return { kind: reading.kind, minutesLeft: Math.max(0, reading.expectedMs - elapsedMs) / 60_000, progress: Math.min(MAX_PROGRESS, elapsedMs / reading.expectedMs) }
}
