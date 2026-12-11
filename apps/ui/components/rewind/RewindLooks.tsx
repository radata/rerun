'use client'

import { isWhiteLabel } from '@rerun/contracts'
import { CoworkerPortraitsProvider } from '@rerun/ui/inbox'
import { BuddyLooksProvider, type BuddyLook } from '@rerun/ui/iso-grid'
import { useMemo, type ReactNode } from 'react'

import { useBrand } from '@/components/brand/BrandProvider'

import type { RewindYear } from './types'

// Away from the board (the public page, the mobile app's view), the coworkers wear the looks their
// year carries, or their picture and initials in a white label workspace.
export function RewindLooks({ year, children }: { year: RewindYear; children: ReactNode }) {
    const brand = useBrand()
    const looks = useMemo(() => new Map<string, BuddyLook>(year.coworkers.flatMap(coworker => (coworker.look ? [[coworker.id, coworker.look] as const] : []))), [year.coworkers])
    const portraits = useMemo(() => new Map(year.coworkers.map(coworker => [coworker.id, { name: coworker.name, imageUrl: coworker.look?.image?.url ?? null }])), [year.coworkers])
    const looked = <BuddyLooksProvider looks={looks}>{children}</BuddyLooksProvider>
    return isWhiteLabel(brand) ? (
        <CoworkerPortraitsProvider coworkers={portraits}>
            {looked}
        </CoworkerPortraitsProvider>
    ) : (
        looked
    )
}
