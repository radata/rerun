import { isEngineTransition, settleMachineTransition, type EngineTransition, type MachineHealthView, type MachineTransition, type MachineTransitionView } from '@rerun/contracts'
import { useFocusEffect } from 'expo-router'
import { useCallback, useSyncExternalStore } from 'react'

import { fetchMachineHealth } from '@/api/machine'
import { useAuth } from '@/auth/AuthProvider'

// How long the Home says the machine is back before the banner goes away.
const BACK_MS = 5_000
// While the machine is away, the chat reads it as often as the web board does.
export const AWAY_REFRESH_MS = 15_000
// Two screens that read the machine as they mount (the Home beside a chat) see one moment of it: the
// second read says nothing the first did not, and must not count as a second silence.
const DUPLICATE_READ_MS = 5_000

// `back`: a transition just ended, for the moment the Home says the machine is back. `restartStrikes`:
// the reads in a row that found the engine silent for no recorded reason. `readAt`: the last read kept.
type MachineState = { workspaceId: number | null; transition: MachineTransitionView | null; back: boolean; restartStrikes: number; readAt: number }

let state: MachineState = { workspaceId: null, transition: null, back: false, restartStrikes: 0, readAt: 0 }
let backTimer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

function setState(next: MachineState) {
    state = next
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

// What the last read of the hub said of the workspace's machine. An older hub sends no `transition`:
// nothing is away. A saturated machine is silent too, with its own banner: it has not come back.
export function reportMachineHealth(workspaceId: number, view: MachineHealthView) {
    const now = Date.now()
    const sameWorkspace = state.workspaceId === workspaceId
    if (sameWorkspace && now - state.readAt < DUPLICATE_READ_MS) return
    const reading = view.transition ?? null
    const settled = settleMachineTransition(reading, sameWorkspace ? state.transition : null, sameWorkspace ? state.restartStrikes : 0)
    const transition = settled.transition
    const cameBack = sameWorkspace && state.transition !== null && reading === null && view.alert?.kind !== 'saturated'
    setState({ workspaceId, transition, back: cameBack || (sameWorkspace && state.back && !transition), restartStrikes: settled.restartStrikes, readAt: now })
    if (!cameBack) return
    if (backTimer) clearTimeout(backTimer)
    backTimer = setTimeout(() => setState({ ...state, back: false }), BACK_MS)
}

function useMachineState(): MachineState {
    return useSyncExternalStore(subscribe, () => state)
}

// What the machine of the signed-in workspace goes through, null when it answers.
export function useMachineTransition(): MachineTransitionView | null {
    const { me } = useAuth()
    const current = useMachineState()
    return current.workspaceId === me?.workspace.id ? current.transition : null
}

export function useMachineAway(): MachineTransition | null {
    return useMachineTransition()?.kind ?? null
}

function useEngineAway() {
    const away = useMachineAway()
    return isEngineTransition(away) ? away : null
}

// True for a few seconds after the machine came back.
export function useMachineBack(): boolean {
    const { me } = useAuth()
    const current = useMachineState()
    return current.workspaceId === me?.workspace.id && current.back
}

// How often a screen reads the machine: `restingMs` while it answers, and as often as the web board
// while it is away or has just been found silent once, so a restart shows before it is over.
export function useMachineReadEvery(restingMs: number): number {
    const { me } = useAuth()
    const current = useMachineState()
    const watching = current.workspaceId === me?.workspace.id && (current.transition !== null || current.restartStrikes > 0)
    return watching ? AWAY_REFRESH_MS : restingMs
}

// A chat reads the machine once a minute, so a backup that starts while it is open is explained.
const CHAT_REFRESH_MS = 60_000

// What a chat says over its composer: the engine away (nothing can be sent), or back for a moment.
export function useChatMachineNotice(): EngineTransition | 'back' | null {
    const away = useEngineAway()
    const back = useMachineBack()
    useMachineHealthPoll(useMachineReadEvery(CHAT_REFRESH_MS))
    return away ?? (back ? 'back' : null)
}

// Reads the machine while a screen that needs it is in front, every `intervalMs`.
export function useMachineHealthPoll(intervalMs: number, onView?: (view: MachineHealthView) => void) {
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    useFocusEffect(
        useCallback(() => {
            if (!accessToken || !workspaceId) return
            const read = () =>
                fetchMachineHealth({ accessToken, workspaceId })
                    .then(view => {
                        reportMachineHealth(workspaceId, view)
                        onView?.(view)
                    })
                    .catch(() => {})
            read()
            const timer = setInterval(read, intervalMs)
            return () => clearInterval(timer)
        }, [accessToken, workspaceId, intervalMs, onView])
    )
}
