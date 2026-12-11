'use client'

import type { MachineTransition, MachineTransitionView } from '@rerun/contracts'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { GlassStatus, Progress } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'

import { ArchiveIcon, ChevronDownIcon, HistoryIcon, type LucideIcon, PowerIcon, RefreshCwIcon, UploadIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

// `back` is the short moment after a transition, when the coworkers answer again.
export type MachineTransitionState = MachineTransition | 'back'

// When the coworkers come back; null when nothing moves (an archived machine waits for its plan).
export type MachineTransitionEta = Pick<MachineTransitionView, 'minutesLeft' | 'progress'>

const ICON_OF: Record<MachineTransition, LucideIcon> = {
    backup: UploadIcon,
    updating: RefreshCwIcon,
    restarting: PowerIcon,
    archived: ArchiveIcon,
    restoring: HistoryIcon,
}

function useEtaText(eta: MachineTransitionEta): string {
    const t = useTranslations('layout.machineState')
    if (eta.minutesLeft === null) return t('etaUnknown')
    if (eta.minutesLeft < 1) return t('etaSoon')
    return t('eta', { minutes: Math.round(eta.minutesLeft) })
}

function StateIcon({ state, className }: { state: MachineTransition; className?: string }) {
    const Glyph = ICON_OF[state]
    return <Glyph aria-hidden className={cn('shrink-0', state === 'updating' && 'motion-safe:animate-spin [animation-duration:2.4s]', className)} />
}

const SLEEPERS = ['buddy-a', 'buddy-b', 'buddy-c']

type CardProps = {
    state: MachineTransitionState
    eta: MachineTransitionEta | null
    // In place of the state's own title: a workspace paused by its organization, a restore that failed.
    title?: string
    // In place of the state's own sentence: who manages the workspace, how long its data is kept.
    description?: string
    // In place of the time left: the step a restore is at.
    etaText?: string
    action?: ReactNode
}

// In the middle of the board, the coworkers drawn asleep with what wakes them.
export function MachineTransitionCard({ state, eta, title: titleOverride, description, etaText, action }: CardProps) {
    const t = useTranslations('layout.machineState')
    const back = state === 'back'
    const title = titleOverride ?? (back ? t('back.title') : t(`${state}.title`))

    return (
        <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl border border-border bg-card px-6 py-7 text-center shadow-lg">
            <Sleepers awake={back} />
            <div className="space-y-1">
                <p className="flex items-center justify-center gap-2 text-base font-medium">
                    {back ? <GlassStatus size="xs" /> : <StateIcon state={state} className="size-4 text-muted-foreground" />}
                    {title}
                </p>
                <p className="text-sm text-muted-foreground">{description ?? (back ? t('back.description') : t(`${state}.description`))}</p>
            </div>
            {!back && eta && <EtaBar eta={eta} text={etaText} />}
            {action && <div className="flex flex-wrap items-center justify-center gap-2">{action}</div>}
        </div>
    )
}

function EtaBar({ eta, text }: { eta: MachineTransitionEta; text?: string }) {
    const label = useEtaText(eta)
    return (
        <div className="flex w-full max-w-56 flex-col items-center gap-2">
            <Progress value={eta.progress === null ? null : eta.progress * 100} size="sm" label={text ?? label} />
            <span className="text-xs text-muted-foreground tabular-nums">{text ?? label}</span>
        </div>
    )
}

// Three buddies, the middle one a little larger and in front.
function Sleepers({ awake }: { awake: boolean }) {
    return (
        <div className="flex items-end justify-center">
            {SLEEPERS.map((id, index) => (
                <span key={id} className={cn('relative', index > 0 && '-ms-3', index === 1 && 'z-10 -translate-y-1')}>
                    <AgentBuddy agentId={id} mood={awake ? 'idle' : 'asleep'} size={index === 1 ? 56 : 44} animated={awake} facing={index === 2 ? 'left' : 'right'} />
                </span>
            ))}
        </div>
    )
}

// In place of the model pill's "Loading" while the machine is away.
export function MachineWaitPill({ state }: { state: MachineTransition }) {
    const t = useTranslations('layout.machineState')
    return (
        <div className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground">
            <StateIcon state={state} className="size-3" />
            {t('modelWaiting')}
            <ChevronDownIcon className="size-3" />
        </div>
    )
}

// Over the composer, so a message written meanwhile knows where it stands, then a moment to say the
// machine is back.
export function MachineComposerNotice({ state }: { state: MachineTransition | 'back' }) {
    const t = useTranslations('layout.machineState')
    return (
        <p role="status" className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
            {state === 'back' ? <GlassStatus size="xs" /> : <StateIcon state={state} className="size-3.5" />}
            <span className="min-w-0 truncate">
                <span className="font-medium text-foreground">{t(`${state}.title`)}</span> · {state === 'back' ? t('back.description') : t('composer')}
            </span>
        </p>
    )
}
