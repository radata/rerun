'use client'

import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'

import { runPlanChange } from '@/ee/lib/billing/plan-payment'
import { MACHINE_SIZES, MAX_STORAGE_PACKS, compareMachineSizes, machineDiskGib, type MachineSize } from '@/ee/lib/billing/plans'
import { useErrorText } from '@/hooks/useErrorText'
import { useBillingStore } from '@/stores/billing.store'
import { fitsOnDisk, isMachineResizing, type MachineReading } from '@rerun/contracts'

import { usePlanQuote } from '../usePlanQuote'
import { planBillCents } from './account'
import { billingDate } from './bits'
import type { PanelProps } from './views'

// The sizes and the storage a smaller machine could not take: what the machine holds today would
// fill its disk. Unknown while the machine never reported its disk.
export function tooFullFor(machine: MachineReading | null, size: MachineSize, packs: number, giftedStorageGib: number): boolean {
    if (!machine) return false
    const diskGib = machineDiskGib(size, packs, giftedStorageGib)
    return diskGib < machine.diskGib && !fitsOnDisk(machine.usedDiskGib, diskGib)
}

export function minPacksFor(machine: MachineReading | null, size: MachineSize, maxPacks: number, giftedStorageGib: number): number {
    for (let packs = 0; packs < maxPacks; packs++) if (!tooFullFor(machine, size, packs, giftedStorageGib)) return packs
    return maxPacks
}

// The size and storage picked on the Machine page, kept by the dialog while a card is added.
export type MachineDraft = { size: MachineSize; packs: number }

// What the Machine page picks and what it costs, whatever its layout. A larger machine is billed today
// for the rest of the period and grows within minutes; a smaller one lands at the renewal. On a trial
// any change starts Pro today, so the whole plan is billed with it.
export function useMachineChange({ state, onDone, draft, onDraft }: Pick<PanelProps, 'state' | 'onDone'> & { draft?: MachineDraft | null; onDraft?: (draft: MachineDraft) => void }) {
    const t = useTranslations('billing.machine')
    const tSize = useTranslations('billing.machine.sizes')
    const locale = useLocale()
    const errorText = useErrorText()
    const upgrade = useBillingStore(s => s.upgrade)
    const held = state.heldMachine
    const gifted = state.giftedStorageGib
    const [size, setSizeState] = useState<MachineSize>(draft?.size ?? state.machineSize)
    const [packs, setPacksState] = useState(draft?.packs ?? state.quantities.storage_pack)
    const setSize = (next: MachineSize) => {
        setSizeState(next)
        onDraft?.({ size: next, packs })
    }
    const setPacks = (next: number) => {
        setPacksState(next)
        onDraft?.({ size, packs: next })
    }
    const [accepted, setAccepted] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const trial = state.status === 'trialing'
    const lockedReason = state.status === 'past_due' ? t('locked.pastDue') : state.cancelAtPeriodEnd ? t('locked.canceling') : undefined
    const renewal = state.periodEnd ? billingDate(state.periodEnd, locale) : t('yourRenewal')
    const machine = state.machine
    const usedGb = Math.ceil(machine?.usedDiskGib ?? 0)
    const unavailable = Object.fromEntries(MACHINE_SIZES.filter(each => tooFullFor(machine, each, packs, gifted)).map(each => [each, t('tooFull', { used: usedGb, size: machineDiskGib(each, packs, gifted) })]))
    const minPacks = minPacksFor(machine, size, MAX_STORAGE_PACKS, gifted)
    const lessReason = t('tooFull', { used: usedGb, size: machineDiskGib(size, Math.max(0, packs - 1), gifted) })

    const quantities = { ...state.quantities, storage_pack: packs }
    const selection = { quantities, interval: state.interval, machineSize: size }
    const changed = size !== state.machineSize || packs !== state.quantities.storage_pack
    const quote = usePlanQuote(selection, changed && !lockedReason)
    const heldDisk = machineDiskGib(held.machineSize, held.storagePacks, gifted)
    const targetDisk = machineDiskGib(size, packs, gifted)
    const sizeChange = compareMachineSizes(size, held.machineSize)
    const grows = sizeChange > 0 || targetDisk > heldDisk
    const shrinks = sizeChange < 0 || targetDisk < heldDisk
    const startsPro = trial && changed
    const pending = state.pendingDowngrade.machine_size !== undefined || state.pendingDowngrade.storage_packs !== undefined
    const resizing = !pending && isMachineResizing(machine, held.machineSize, heldDisk)
    const needsCard = !state.hasPaymentMethod

    // A trial's charge is the whole new plan, so its list price stands in while the preview is out; a
    // proration only Stripe knows, so a paid plan's amount stays unsaid without one.
    const recurringCents = planBillCents({ ...state, machineSize: size }, quantities, state.interval)
    const dueCents = quote === 'loading' ? null : (quote?.dueTodayCents ?? (startsPro ? recurringCents : null))

    const apply = async (success: { title: string; body: string }) => {
        if (submitting) return
        setSubmitting(true)
        setError(null)
        const result = await runPlanChange(selection)
        setSubmitting(false)
        if (!result.ok) return setError(errorText(result))
        if (startsPro) upgrade?.onPaid?.()
        onDone(success)
    }

    const from = { size: tSize(held.machineSize), disk: heldDisk }
    const to = { size: tSize(size), disk: targetDisk }
    const pay = () => void apply(startsPro ? { title: t('success.proTitle', to), body: t('success.upBody') } : { title: t('success.upTitle', to), body: t('success.upBody') })
    const keep = () => void apply({ title: t('success.keptTitle', from), body: t('success.keptBody') })
    const switchLater = () => void apply({ title: t('success.downTitle', { ...to, date: renewal }), body: t('success.downBody') })

    return {
        state,
        trial,
        lockedReason,
        renewal,
        machine,
        usedGb,
        unavailable,
        minPacks,
        lessReason,
        size,
        setSize,
        packs,
        setPacks,
        accepted,
        setAccepted,
        submitting,
        error,
        changed,
        quote,
        dueCents,
        recurringCents,
        held,
        sizeChange,
        grows,
        shrinks,
        startsPro,
        pending,
        resizing,
        needsCard,
        from,
        to,
        pay,
        keep,
        switchLater,
    }
}

export type MachineChange = ReturnType<typeof useMachineChange>
