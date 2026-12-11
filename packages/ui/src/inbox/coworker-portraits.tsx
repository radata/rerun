'use client'

import { createContext, useContext, type ReactNode } from 'react'

import type { BuddyMood } from '../iso-grid/types'
import type { OrbActivity } from '../foreman/Orb'

export type PortraitIdentity = { name: string; imageUrl: string | null }

type Portraits = { coworkers: ReadonlyMap<string, PortraitIdentity>; chiefOfStaff?: PortraitIdentity }

// Set by a white label workspace: its coworkers wear a picture or their initials instead of Rerun's
// buddy, and what still names a Chief of Staff its initials instead of Rerun's orb. Left out (Rerun's
// workspaces, the landing, the labs), every buddy and orb stays drawn.
const CoworkerPortraits = createContext<Portraits | null>(null)

export function CoworkerPortraitsProvider({ coworkers, chiefOfStaff, children }: Portraits & { children: ReactNode }) {
    return <CoworkerPortraits.Provider value={{ coworkers, chiefOfStaff }}>{children}</CoworkerPortraits.Provider>
}

export function useCoworkerPortraits(): Portraits | null {
    return useContext(CoworkerPortraits)
}

// What the orb's activity reads as on a portrait's ring.
export function orbMood(state: OrbActivity): BuddyMood {
    return state === 'thinking' || state === 'speaking' ? 'working' : 'idle'
}
