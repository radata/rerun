'use client'

import { isEngineTransition } from '@rerun/contracts'
import { useTranslations } from 'next-intl'

import type { ComposerGate } from '@/components/chat/ChatComposer'
import { MachineComposerNotice } from '@/components/machine/MachineTransition'
import { useMachineHealthStore } from '@/stores/machine-health.store'

const KEEP_DRAFT = () => {}

// A message sent while the engine is away would fail: it waits in the composer, which says why, until
// the machine is back, which the composer says for a moment. Null when there is nothing to say. Only
// the health poll speaks here: an archived workspace locks its chats on its own, and a composer drawn
// outside a session (a lab) still works.
export function useMachineComposerGate(): ComposerGate | null {
    const machineAway = useMachineHealthStore(state => state.transition?.kind ?? null)
    const back = useMachineHealthStore(state => state.back)
    const t = useTranslations('layout.machineState')
    if (isEngineTransition(machineAway)) return { ready: false, onBlocked: KEEP_DRAFT, hint: <MachineComposerNotice state={machineAway} />, disabledReason: t(`${machineAway}.title`) }
    return back ? { ready: true, onBlocked: KEEP_DRAFT, hint: <MachineComposerNotice state="back" /> } : null
}
