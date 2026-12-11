'use client'

import { MACHINE_SPECS, type MachineReading } from '@rerun/contracts'
import { formatDuration } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'

import { SaturationStrip } from '@/components/layout/MachineSaturationRecap'
import { MachineUsage } from '@/ee/components/dialogs/billing/tiles/MachineUsage'

import { MachineSizeButton, type MachineResize } from './MachineSize'
import { Dot, Section } from './parts'

// How the client's machine holds up: what it uses right now, and the minutes of each of the last 24
// hours it was full. `hours` is null until the machine has run.
export type MachinePerformance = { reading: MachineReading | null; hours: number[] | null; failedTasks: number }

type MachineSectionProps = {
    workspaceName: string
    resize: MachineResize
    performance: MachinePerformance
    reason?: string
}

export function MachineSection({ workspaceName, resize, performance, reason }: MachineSectionProps) {
    const t = useTranslations('organization.machine.perf')
    const tResize = useTranslations('organization.machine.size')
    const tSize = useTranslations('billing.machine.sizes')
    const diskGib = performance.reading?.diskGib ?? MACHINE_SPECS[resize.current].diskGib
    return (
        <Section
            title={t('title')}
            meta={tSize(resize.current)}
            actions={<MachineSizeButton workspaceName={workspaceName} resize={resize} reason={reason} />}
        >
            <div className="@container flex flex-col gap-4 pt-4">
                {resize.resizing && (
                    <p className="flex items-center gap-2 text-sm text-pretty">
                        <Dot tone="neutral" />
                        {tResize('resizing')}
                    </p>
                )}
                <div className="grid gap-8 @2xl:grid-cols-2">
                    <div className="flex flex-col gap-3">
                        <p className="text-xs font-medium text-muted-foreground">{t('now')}</p>
                        <MachineUsage size={resize.current} diskGib={diskGib} machine={performance.reading} />
                    </div>
                    <div className="flex flex-col gap-3">
                        <p className="text-xs font-medium text-muted-foreground">{t('day')}</p>
                        <DayChart performance={performance} />
                        <Verdict performance={performance} />
                    </div>
                </div>
            </div>
        </Section>
    )
}

function DayChart({ performance }: { performance: MachinePerformance }) {
    const t = useTranslations('organization.machine.perf')
    const hours = performance.hours ?? Array<number>(24).fill(0)
    return (
        <div className="flex flex-col gap-1.5">
            <SaturationStrip hours={hours} className="h-12 w-full" />
            <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
                <span>{t('ago')}</span>
                <span>{t('nowTick')}</span>
            </div>
        </div>
    )
}

// One sentence on the day: full for how long, and the tasks that failed meanwhile.
function Verdict({ performance }: { performance: MachinePerformance }) {
    const t = useTranslations('organization.machine.perf')
    const locale = useLocale()
    const minutes = performance.hours?.reduce((sum, each) => sum + each, 0) ?? 0
    const text = performance.hours === null ? t('notRunning') : minutes > 0 ? t('overloaded', { duration: formatDuration(minutes * 60_000, locale), count: performance.failedTasks }) : t('calm')
    const tone = performance.hours === null ? 'neutral' : minutes > 0 ? 'amber' : 'green'
    return (
        <p className="flex items-center gap-2 text-sm text-pretty">
            <Dot tone={tone} />
            {text}
        </p>
    )
}
