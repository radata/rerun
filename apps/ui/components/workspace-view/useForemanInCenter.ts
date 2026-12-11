'use client'

import { useBoardStore } from '@/stores/board.store'
import { selectForemanOpen, useForemanStore } from '@/stores/foreman.store'
import { useForemanVisible } from '@/components/foreman/useForemanVisible'

/**
 * In the Simple view the Chief of Staff and a coworker share the middle, one at a time: it is on show
 * while its column is open and no coworker is. Read the same way by the frame, the list and its tile.
 */
export function useForemanInCenter(): boolean {
    const visible = useForemanVisible()
    const open = useForemanStore(selectForemanOpen)
    const coworkerOpen = useBoardStore(s => s.selectedAgentId !== null)
    return visible && open && !coworkerOpen
}
