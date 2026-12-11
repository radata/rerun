import type { MachineResources, MachineTransitionView } from '@rerun/contracts'
import { create } from 'zustand'

// How long the board says the machine is back before it gets out of the way.
const BACK_MS = 5_000

let backTimer: ReturnType<typeof setTimeout> | null = null

// What the 10 s health poll last read of the workspace's machine: the engine's own sample, whether
// its host sees it saturated while the engine does not answer, and otherwise what stopped it.
// `back`: a transition just ended, for the moment the board says the machine is back.
type MachineHealthState = {
    resources: MachineResources | null
    saturated: boolean
    transition: MachineTransitionView | null
    back: boolean
    setMachineHealth: (health: { resources: MachineResources | null; saturated: boolean; transition: MachineTransitionView | null }) => void
    markBack: () => void
}

export const useMachineHealthStore = create<MachineHealthState>(set => ({
    resources: null,
    saturated: false,
    transition: null,
    back: false,
    setMachineHealth: ({ resources, saturated, transition }) => set(transition ? { resources, saturated, transition, back: false } : { resources, saturated, transition }),
    markBack: () => {
        if (backTimer) clearTimeout(backTimer)
        set({ back: true })
        backTimer = setTimeout(() => set({ back: false }), BACK_MS)
    },
}))
