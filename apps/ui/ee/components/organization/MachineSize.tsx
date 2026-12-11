'use client'

import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'

import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { MachineSizeCards } from '@/ee/components/dialogs/billing/machine/MachinePicker'
import { SummaryRows } from '@/ee/components/dialogs/billing/parts'
import { tooFullFor } from '@/ee/components/dialogs/billing/tiles/useMachineChange'
import { compareMachineSizes, machinePriceCents } from '@/ee/lib/billing/plans'
import { ServerIcon } from '@/lib/icons'
import { MACHINE_SIZES, PLAN_CURRENCY, formatAmount, machineDiskGib, type MachineReading, type MachineSize } from '@rerun/contracts'

import type { ConsoleResult } from './types'

// The size of a client's machine, as the agency changes it from the console. The agency pays for it,
// so the price shown is what its organization pays a month on top of the workspace.
export type MachineResize = {
    current: MachineSize
    // What the machine runs on and holds right now, null until it has run.
    machine: MachineReading | null
    storagePacks: number
    giftedStorageGib: number
    resizing: boolean
    // Why this person may not change it, when only the organization's owners may.
    blockReason?: string
    onResize: (size: MachineSize) => Promise<ConsoleResult>
}

type ResizeProps = { workspaceName: string; resize: MachineResize; reason?: string }

function useResizeDraft({ resize, reason }: ResizeProps) {
    const t = useTranslations('organization.machine.size')
    const tSize = useTranslations('billing.machine.sizes')
    const locale = useLocale()
    const [size, setSize] = useState<MachineSize>(resize.current)
    const [submitting, setSubmitting] = useState(false)
    const usedGb = Math.ceil(resize.machine?.usedDiskGib ?? 0)
    const diskOf = (each: MachineSize) => machineDiskGib(each, resize.storagePacks, resize.giftedStorageGib)
    const unavailable: Partial<Record<MachineSize, string>> = Object.fromEntries(
        MACHINE_SIZES.filter(each => tooFullFor(resize.machine, each, resize.storagePacks, resize.giftedStorageGib)).map(each => [each, t('tooFull', { used: usedGb, disk: diskOf(each) })]),
    )
    const lockedReason = reason ?? (resize.resizing ? t('resizing') : undefined)
    const direction = compareMachineSizes(size, resize.current)
    const deltaCents = machinePriceCents(size) - machinePriceCents(resize.current)
    const money = (cents: number) => formatAmount(cents, PLAN_CURRENCY, locale)
    const impact = direction === 0 ? null : [
        { label: t('rows.organization'), value: t(deltaCents >= 0 ? 'cost.more' : 'cost.less', { amount: money(Math.abs(deltaCents)) }) },
        { label: t('rows.machine'), value: t(direction > 0 ? 'grows' : 'shrinks') },
    ]
    const submit = async () => {
        if (direction === 0 || submitting) return false
        setSubmitting(true)
        const result = await resize.onResize(size)
        setSubmitting(false)
        return result.ok
    }
    return { size, setSize, unavailable, lockedReason, direction, impact, submitting, submit, moveLabel: t('move', { size: tSize(size) }) }
}

export function MachineSizeButton(props: ResizeProps) {
    const t = useTranslations('organization.machine.size')
    const [open, setOpen] = useState(false)
    return (
        <>
            <TooltipDisabledReason reason={props.reason}>
                <Button variant="outline" size="sm" disabled={!!props.reason} onClick={() => setOpen(true)}>
                    <ServerIcon />
                    {t('changeSize')}
                </Button>
            </TooltipDisabledReason>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="sm:max-w-2xl">{open && <MachineSizeDialogBody {...props} onClose={() => setOpen(false)} />}</DialogContent>
            </Dialog>
        </>
    )
}

// The size cards of billing, and what the change means for the organization and the machine.
function MachineSizeDialogBody({ onClose, ...props }: ResizeProps & { onClose: () => void }) {
    const t = useTranslations('organization.machine.size')
    const tCommon = useTranslations('common')
    const draft = useResizeDraft(props)
    return (
        <>
            <DialogHeaderBar icon={ServerIcon} title={t('title')} description={t('description', { name: props.workspaceName })} />
            <div className="@container flex flex-col gap-4 p-4">
                <MachineSizeCards current={props.resize.current} selected={draft.size} interval="monthly" onSelect={draft.setSize} unavailable={draft.unavailable} disabledReason={draft.lockedReason} />
                {draft.impact && <SummaryRows rows={draft.impact} />}
                {draft.impact && <p className="text-xs text-muted-foreground">{t('keeps')}</p>}
            </div>
            <DialogFooter>
                <Button variant="outline" onClick={onClose}>
                    {tCommon('cancel')}
                </Button>
                <Button disabled={!draft.impact} loading={draft.submitting} onClick={async () => (await draft.submit()) && onClose()}>
                    {draft.impact ? draft.moveLabel : t('title')}
                </Button>
            </DialogFooter>
        </>
    )
}
