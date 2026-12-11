'use client'

import type { MachineTransition } from '@rerun/contracts'
import { useEffect, useRef } from 'react'

import type { MachineTransitionEta, MachineTransitionState } from '@/components/machine/MachineTransition'
import { useWorkspaceAccess } from '@/hooks/useWorkspaceAccess'
import { useMachineHealthStore } from '@/stores/machine-health.store'

// What the workspace's machine is going through right now, null when it answers: an archived or
// restoring workspace first (its columns say so), then what the health poll read of a silent engine.
export function useMachineAway(): MachineTransition | null {
    const { access } = useWorkspaceAccess()
    const transition = useMachineHealthStore(state => state.transition?.kind ?? null)
    if (access === 'paused') return 'archived'
    if (access === 'restoring') return 'restoring'
    return transition
}

// The same, with when it comes back, and the short `back` moment once it does.
export function useMachineTransition(): { state: MachineTransitionState; eta: MachineTransitionEta | null } | null {
    const { access } = useWorkspaceAccess()
    const transition = useMachineHealthStore(state => state.transition)
    const back = useMachineHealthStore(state => state.back)

    const previousAccess = useRef(access)
    useEffect(() => {
        if (previousAccess.current === 'restoring' && access === 'live') useMachineHealthStore.getState().markBack()
        previousAccess.current = access
    }, [access])

    if (access === 'paused') return { state: 'archived', eta: null }
    if (access === 'restoring') return { state: 'restoring', eta: { minutesLeft: null, progress: null } }
    if (transition) return { state: transition.kind, eta: { minutesLeft: transition.minutesLeft, progress: transition.progress } }
    return back ? { state: 'back', eta: null } : null
}
