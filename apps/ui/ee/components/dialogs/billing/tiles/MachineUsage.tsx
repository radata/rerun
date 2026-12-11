'use client'

import { DISK_ALERT_FULL_SHARE, DISK_ALERT_WARN_SHARE, MACHINE_SPECS, type MachineReading, type MachineSize } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'

import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'

type Meter = { key: 'disk' | 'memory' | 'cpu'; label: string; share: number | null; percent: string | null; detail: string }

// Rounded to the whole percent shown, so that a line reading "80%" is always the colour of 80%.
const shareOf = (part: number, whole: number) => Math.round(Math.min(1, part / whole) * 100) / 100

function toneOf(share: number | null) {
    if (share === null || share < DISK_ALERT_WARN_SHARE) return 'brand' as const
    return share >= DISK_ALERT_FULL_SHARE ? ('destructive' as const) : ('warning' as const)
}

function useMeters(size: MachineSize, diskGib: number, machine: MachineReading | null): Meter[] {
    const t = useTranslations('billing.tiles.home.machine.usage')
    const locale = useLocale()
    const spec = MACHINE_SPECS[size]
    const gb = (value: number) => formatNumber(value, locale, { maximumFractionDigits: value < 10 ? 1 : 0 })
    const percentOf = (share: number | null) => (share === null ? null : formatNumber(share, locale, { style: 'percent', maximumFractionDigits: 0 }))
    const usedDisk = machine?.usedDiskGib ?? null
    const usage = machine?.usage ?? null
    const diskShare = usedDisk === null ? null : shareOf(usedDisk, diskGib)
    const memoryShare = usage ? shareOf(usage.usedMemoryGib, usage.memoryGib) : null
    const cpuShare = usage ? shareOf(usage.cpuShare, 1) : null
    return [
        { key: 'disk', label: t('disk'), share: diskShare, percent: percentOf(diskShare), detail: usedDisk === null ? t('total', { total: gb(diskGib) }) : t('used', { used: gb(usedDisk), total: gb(diskGib) }) },
        { key: 'memory', label: t('memory'), share: memoryShare, percent: percentOf(memoryShare), detail: usage ? t('used', { used: gb(usage.usedMemoryGib), total: gb(usage.memoryGib) }) : t('total', { total: gb(spec.memoryGib) }) },
        { key: 'cpu', label: t('cpu'), share: cpuShare, percent: percentOf(cpuShare), detail: t('vcpus', { count: usage?.vcpus ?? spec.vcpus }) },
    ]
}

// How full the machine is: its disk, and the memory and CPU of the last minute.
export function MachineUsage({ size, diskGib, machine, className }: { size: MachineSize; diskGib: number; machine: MachineReading | null; className?: string }) {
    const meters = useMeters(size, diskGib, machine)
    return (
        <div className={cn('flex flex-col gap-3', className)}>
            {meters.map((meter) => (
                <div key={meter.key} className="flex flex-col gap-1.5">
                    <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                        <span className="text-muted-foreground">{meter.label}</span>
                        <span className="truncate tabular-nums">
                            {meter.percent && <span className="font-medium text-foreground">{meter.percent}</span>}
                            <span className="text-muted-foreground">
                                {meter.percent && ' · '}
                                {meter.detail}
                            </span>
                        </span>
                    </div>
                    <Progress value={(meter.share ?? 0) * 100} size="sm" tone={toneOf(meter.share)} label={meter.label} />
                </div>
            ))}
        </div>
    )
}

