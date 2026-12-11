'use client'

import { bestEffort } from '@rerun/contracts'
import { formatDate } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useState } from 'react'

import { getWorkspaceRestoreStageAction } from '@/app/api/_actions/workspace-restore.actions'
import { ContactManagerButton } from '@/components/brand/ContactManagerButton'
import { MachineTransitionCard, type MachineTransitionEta, type MachineTransitionState } from '@/components/machine/MachineTransition'
import { useMachineTransition } from '@/components/machine/useMachineTransition'
import { Button } from '@/components/ui/button'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useVisibleInterval } from '@/hooks/useVisibleInterval'
import { useWorkspaceAccess } from '@/hooks/useWorkspaceAccess'
import type { RestoreStage } from '@/lib/archive/restore-stage'
import { ExternalLinkIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useBillingStore } from '@/stores/billing.store'
import { useIsWorkspaceAdmin } from '@/supabase/session/SessionProvider'

const RESTORE_STEPS: readonly Exclude<RestoreStage, 'waiting' | 'failed'>[] = ['machine', 'data', 'agents']

const STAGE_POLL_MS = 4000

export function formatKeptUntil(date: Date, locale: string): string {
    return formatDate(date, locale, { month: 'short', day: 'numeric' })
}

// The card in the middle of the board while the workspace's machine is away: the one place that says
// what it is going through, when it comes back, and, for an archived one, how out. `veil`: on a phone
// the card sits over the list, which it dims and leaves usable around it. `besidePanel`: a coworker's
// panel is open on the board, the card centres in the room left of it at its widest.
export function MachineTransitionOverlay({ veil = false, besidePanel = false, className }: { veil?: boolean; besidePanel?: boolean; className?: string }) {
    const shown = useMachineTransition()
    if (!shown) return null
    return (
        <div className={cn('pointer-events-none absolute inset-0 z-30 flex items-center justify-center p-4', veil && 'bg-background/70', besidePanel && 'md:pe-[calc(min(800px,60vw)+1rem)]', className)}>
            <div role="status" className="pointer-events-auto flex w-full justify-center motion-safe:animate-in motion-safe:fade-in">
                <ShownCard state={shown.state} eta={shown.eta} />
            </div>
        </div>
    )
}

function ShownCard({ state, eta }: { state: MachineTransitionState; eta: MachineTransitionEta | null }) {
    if (state === 'archived') return <ArchivedCard />
    if (state === 'restoring') return <RestoringCard />
    return <MachineTransitionCard state={state} eta={eta} />
}

function ArchivedCard() {
    const { keptUntil, paymentFailed, manager } = useWorkspaceAccess()
    const t = useTranslations('layout')
    const tManaged = useTranslations('managed.paused')
    const locale = useLocale()

    if (manager) {
        return (
            <MachineTransitionCard
                state="archived"
                eta={null}
                title={tManaged('title')}
                description={tManaged('body', { manager: manager.name })}
                action={
                    <>
                        {manager.billingUrl && <PayManagerButton billingUrl={manager.billingUrl} />}
                        <ContactManagerButton manager={manager} short={!!manager.billingUrl} variant={manager.billingUrl ? 'outline' : 'default'} />
                    </>
                }
            />
        )
    }

    const description = paymentFailed ? t('paused.paymentFailed') : keptUntil ? t('paused.savedUntil', { date: formatKeptUntil(keptUntil, locale) }) : undefined
    return <MachineTransitionCard state="archived" eta={null} description={description} action={<Button onClick={() => useBillingStore.getState().openBilling(undefined, 'paused_banner')}>{paymentFailed ? t('paused.updatePayment') : t('machineState.reactivate')}</Button>} />
}

// Only an admin of the workspace pays: the others see why they cannot.
function PayManagerButton({ billingUrl }: { billingUrl: string }) {
    const t = useTranslations('managed')
    const tAdmin = useTranslations('layout.workspaceMenu.adminOnly')
    const admin = useIsWorkspaceAdmin()
    if (!admin)
        return (
            <TooltipDisabledReason reason={tAdmin('billing')}>
                <Button disabled>
                    {t('pay')}
                    <ExternalLinkIcon className="size-3.5" />
                </Button>
            </TooltipDisabledReason>
        )
    return (
        <Button asChild>
            <a href={billingUrl} target="_blank" rel="noopener noreferrer">
                {t('pay')}
                <ExternalLinkIcon className="size-3.5" />
            </a>
        </Button>
    )
}

function useRestoreStage(): RestoreStage {
    const [stage, setStage] = useState<RestoreStage>('machine')
    const poll = useCallback(() => bestEffort(getWorkspaceRestoreStageAction().then(next => next && setStage(next)), 'machine.restore-stage'), [])
    useVisibleInterval(poll, STAGE_POLL_MS)
    return stage
}

// The restore goes through its steps; one that could not land waits for a machine, and one the canary
// refused waits for a human, so neither promises a time.
function RestoringCard() {
    const { manager } = useWorkspaceAccess()
    const stage = useRestoreStage()
    const t = useTranslations('layout.restoring')
    const tManaged = useTranslations('managed.restoring')

    if (stage === 'waiting') return <MachineTransitionCard state="restoring" eta={{ minutesLeft: null, progress: null }} description={manager ? tManaged('waiting') : t('waitingPaid')} etaText={t('waitingHint')} />
    if (stage === 'failed') return <MachineTransitionCard state="restoring" eta={null} title={t('failed')} description={manager ? tManaged('failed') : t('failedPaid')} />

    const current = RESTORE_STEPS.indexOf(stage)
    return <MachineTransitionCard state="restoring" eta={{ minutesLeft: null, progress: (current + 0.5) / RESTORE_STEPS.length }} etaText={stage === 'machine' ? t('steps.machineActive') : t(`steps.${stage}`)} />
}
