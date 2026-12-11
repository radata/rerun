'use client'

import { useIsMobile } from '@rerun/ui/primitives'
import { useState } from 'react'

import { DETAILS_BESIDE_QUERY } from '@/lib/workspace-view'
import { useSimpleDetailsStore } from '@/stores/simple-details.store'

/** From `xl` the card opens as a column beside the chat, below it slides over the chat. */
export function useDetailsBesideChat(): boolean {
    return !useIsMobile(`not all and ${DETAILS_BESIDE_QUERY}`)
}

export function useDetailsOpen(): boolean {
    return useSimpleDetailsStore(s => s.wanted)
}

/**
 * The card column of whoever holds the middle (`owner`): mounted the first time it is `shown`, then
 * kept, so opening it again draws nothing new. It slides only when the card is toggled for the same
 * owner: another coworker or the Chief of Staff taking the middle swaps it in place, as between two
 * coworkers (RER-356).
 */
export function useDetailsColumn(owner: unknown, wanted: boolean, shown: boolean): { mounted: boolean; slides: boolean } {
    const [last, setLast] = useState({ owner, wanted, slides: false, mounted: shown })
    const changed = last.owner !== owner || last.wanted !== wanted
    if (!changed && (last.mounted || !shown)) return last
    const next = { owner, wanted, slides: changed ? last.owner === owner : last.slides, mounted: last.mounted || shown }
    setLast(next)
    return next
}
