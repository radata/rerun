import type { SessionHistoryEntry } from '@rerun/contracts'
import { isRunOf, threadOriginOf, type RoutineRef } from '@rerun/contracts'

import type { ThreadsRequest } from './useThreadPages'

export type ThreadPlace = 'needs' | 'chats' | 'coworkers' | `routine:${string}`

const ROUTINE_PREFIX = 'routine:'

export const routinePlace = (routine: RoutineRef): ThreadPlace => `${ROUTINE_PREFIX}${routine.byTitle ? 't' : 'n'}:${routine.name}`

function routineOf(place: ThreadPlace): RoutineRef | null {
    if (!place.startsWith(ROUTINE_PREFIX)) return null
    const rest = place.slice(ROUTINE_PREFIX.length)
    return { byTitle: rest.startsWith('t'), name: rest.slice(2) }
}

// What the list reads for a place; Needs you comes from the requests waiting, not from the history.
export function requestOfPlace(place: ThreadPlace): ThreadsRequest | null {
    if (place === 'needs') return null
    if (place === 'chats') return { filter: 'chats' }
    if (place === 'coworkers') return { filter: 'coworkers' }
    const routine = routineOf(place)
    return routine && { filter: 'automations', options: { routine } }
}

// Whether a thread sits in a place: one restored from Archived goes back to its own.
export function inPlace(entry: SessionHistoryEntry, place: ThreadPlace): boolean {
    if (place === 'needs') return false
    if (place === 'chats') return threadOriginOf(entry.source) === 'chat'
    if (place === 'coworkers') return threadOriginOf(entry.source) === 'coworker'
    const routine = routineOf(place)
    return !!routine && isRunOf(entry, routine)
}
