'use client'

import { isStoragePackOffered } from '@rerun/cloud/billing'
import { MACHINE_SIZES, type MachineSaturationRecap as SaturationRecap } from '@rerun/contracts'
import { formatDuration } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useState } from 'react'

import { getMachineSaturationRecapAction } from '@/app/api/_actions/machine.actions'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useVisibleInterval } from '@/hooks/useVisibleInterval'
import { ServerIcon, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useBillingStore } from '@/stores/billing.store'
import { useSession } from '@/supabase/session/SessionProvider'

// The recap covers the last 24 hours, sampled once a minute: a quarter of an hour late is soon enough.
const POLL_INTERVAL = 15 * 60 * 1000

// One per workspace, holding the last saturated minute the person put away: a later saturation brings it back.
const dismissedKey = (workspaceId: number | undefined): string => `rerun_machine_recap_dismissed:${workspaceId ?? ''}`

function readDismissed(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

// Who may act on it: an admin buys the larger machine; a member, or a plan that sells no machine, only reads.
export type MachineRecapUpgrade = 'admin' | 'member' | 'none'

// Shown where the live machine banner sits, when that one has nothing to say right now.
export function MachineSaturationRecap() {
    const { workspace, role } = useSession()
    const openBilling = useBillingStore(s => s.openBilling)
    const [recap, setRecap] = useState<SaturationRecap | null>(null)
    const [dismissedNow, setDismissedNow] = useState<string | null>(null)
    const sync = useCallback(async () => setRecap(await getMachineSaturationRecapAction()), [])
    useVisibleInterval(sync, POLL_INTERVAL)

    const key = dismissedKey(workspace?.id)
    const dismissed = dismissedNow ?? readDismissed(key)
    if (!recap || (dismissed && dismissed >= recap.lastSaturatedAt)) return null

    // A plan that sells no machine has nothing to offer the admin, nor anything a member could ask for.
    const sellsMachines = !!workspace && isStoragePackOffered(workspace)
    const upgrade: MachineRecapUpgrade = !sellsMachines ? 'none' : role === 'admin' ? 'admin' : 'member'
    const dismiss = () => {
        try {
            localStorage.setItem(key, recap.lastSaturatedAt)
        } catch {}
        setDismissedNow(recap.lastSaturatedAt)
    }

    return (
        <div className="shrink-0 px-2 pt-2 md:px-0 md:pt-0 md:pb-2">
            <MachineSaturationRecapView recap={recap} upgrade={upgrade} onUpgrade={() => openBilling('machine', 'machine_saturation_recap')} onDismiss={dismiss} />
        </div>
    )
}

type RecapProps = { recap: SaturationRecap; upgrade: MachineRecapUpgrade; onUpgrade: () => void; onDismiss: () => void }

// One line in the slot of the live machine banner: how long the machine was full while nobody was
// looking, the tasks that failed then, the day drawn small, and the way to a larger machine.
export function MachineSaturationRecapView({ recap, upgrade, onUpgrade, onDismiss }: RecapProps) {
    const t = useTranslations('layout.machineRecap')
    const tSizes = useTranslations('billing.machine.sizes')
    const locale = useLocale()
    const duration = formatDuration(recap.hours.reduce((sum, minutes) => sum + minutes, 0) * 60_000, locale)
    const next = MACHINE_SIZES[MACHINE_SIZES.indexOf(recap.size) + 1]

    return (
        <Alert variant="warning" className="flex items-center gap-2 rounded-xl px-3 py-2 sm:gap-3">
            <ServerIcon className="size-4 shrink-0" />
            <p className="line-clamp-2 min-w-0 flex-1 text-sm sm:truncate">
                {t.rich('summary', {
                    duration,
                    count: recap.failedTasks,
                    strong: chunks => <span className="font-medium text-foreground">{chunks}</span>,
                    extra: chunks => <span className="text-muted-foreground max-sm:hidden">{chunks}</span>,
                })}
            </p>
            <SaturationStrip hours={recap.hours} className="hidden w-36 shrink-0 md:flex" />
            {upgrade === 'admin' && next && (
                <Button size="sm" className="shrink-0" onClick={onUpgrade}>
                    {t('action', { size: tSizes(next) })}
                </Button>
            )}
            <Button size="icon-sm" variant="ghost" className="shrink-0" aria-label={t('dismiss')} onClick={onDismiss}>
                <XIcon />
            </Button>
        </Alert>
    )
}

// The last 24 hours, one bar per hour as tall as the minutes the machine was full, the worst hour
// solid (the house chart grammar), an empty hour a hairline.
export function SaturationStrip({ hours, className }: { hours: number[]; className?: string }) {
    const worst = hours.reduce((best, minutes, index) => (minutes > hours[best] ? index : best), 0)
    return (
        <div aria-hidden className={cn('flex h-4 items-end gap-px', className)}>
            {hours.map((minutes, index) => (
                <div key={index} className="flex h-full min-w-0 flex-1 items-end">
                    {minutes > 0 ? (
                        <div
                            className={cn('w-full rounded-[1px]', index === worst ? 'bg-warning' : 'bg-warning/40')}
                            style={{ height: `${Math.max(18, (minutes / 60) * 100)}%`, maskImage: index === worst ? undefined : 'linear-gradient(to bottom, black, rgb(0 0 0 / 0.35))' }}
                        />
                    ) : (
                        <div className="h-px w-full rounded-full bg-border" />
                    )}
                </div>
            ))}
        </div>
    )
}
