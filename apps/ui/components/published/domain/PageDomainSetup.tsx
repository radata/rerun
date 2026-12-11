'use client'

import { GlassStatus, StatusDot, type StatusDotTone } from '@rerun/ui/primitives'
import { fullDateTime } from '@rerun/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import type { ReactNode } from 'react'

import { DnsRecordTable } from '@/components/domains/DnsRecordFields'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { GlobeIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import type { PageDomain, PageDomainStatus } from '@/lib/published/page-domain'

const TONES: Record<PageDomainStatus, StatusDotTone> = { pending: 'attention', lost: 'destructive', active: 'success' }

export function PageDomainStatusText({ status }: { status: PageDomainStatus }) {
    const t = useTranslations('published.domain.status')
    return (
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <StatusDot tone={TONES[status]} />
            {t(status)}
        </span>
    )
}

type StepState = 'done' | 'current' | 'next'

function Marker({ state }: { state: StepState }) {
    if (state === 'done') return <GlassStatus size="xs" />
    return <span className={cn('size-3 rounded-full border-2 bg-background', state === 'current' ? 'border-foreground' : 'border-muted-foreground/40')} />
}

function Step({ state, title, description, action, children }: { state: StepState; title: string; description: ReactNode; action?: ReactNode; children?: ReactNode }) {
    return (
        <li className="relative grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3 pb-6 before:absolute before:start-2 before:top-7 before:bottom-1 before:w-px before:-translate-x-1/2 before:bg-border last:pb-0 last:before:hidden rtl:before:translate-x-1/2">
            <span className="flex h-5 items-center justify-center">
                <Marker state={state} />
            </span>
            <div className="min-w-0 space-y-3">
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className={cn('text-sm font-medium leading-5', state === 'next' && 'text-muted-foreground')}>{title}</p>
                        <p className="text-xs text-muted-foreground">{description}</p>
                    </div>
                    {action}
                </div>
                {children}
            </div>
        </li>
    )
}

type PageDomainTimelineProps = {
    domain: PageDomain
    // The picker of the page the domain opens.
    pageField: ReactNode
    checking: boolean
    blockReason?: string
    onCheck: () => void
}

// What setting a domain up takes, in order: the domain and its page, the records to publish where it
// was bought, the check that reads them, and the certificate.
export function PageDomainTimeline({ domain, pageField, checking, blockReason, onCheck }: PageDomainTimelineProps) {
    const t = useTranslations('published.domain')
    const locale = useLocale()
    return (
        <ol>
            <Step state="done" title={t('setup.domain.title')} description={t('setup.domain.description')}>
                <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2">
                    <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono text-sm">{domain.hostname}</span>
                </div>
                {pageField}
            </Step>
            <Step state="current" title={t('setup.records.title')} description={t('setup.records.description')}>
                <DnsRecordTable records={domain.records} />
            </Step>
            <Step
                state="next"
                title={t('setup.verify.title')}
                description={domain.lastCheckedAt ? t('checkedAt', { time: fullDateTime(domain.lastCheckedAt, locale) }) : t('setup.verify.description')}
                action={
                    <TooltipDisabledReason reason={blockReason}>
                        <Button variant="outline" size="sm" loading={checking} disabled={!!blockReason} onClick={onCheck} className="shrink-0">
                            {t('check')}
                        </Button>
                    </TooltipDisabledReason>
                }
            >
                {domain.problem && (
                    <p className="flex items-center gap-2 text-sm">
                        <StatusDot tone={TONES[domain.status === 'lost' ? 'lost' : 'pending']} />
                        <span className="min-w-0 break-words">{t(`problems.${domain.problem}`)}</span>
                    </p>
                )}
            </Step>
            <Step state="next" title={t('setup.https.title')} description={t('setup.https.description')} />
        </ol>
    )
}

export function DomainNameField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
    const t = useTranslations('published.domain')
    return (
        <Field label={t('hostname')} htmlFor={id} helperText={t('hint')}>
            <Input id={id} autoFocus autoCapitalize="none" autoComplete="off" spellCheck={false} inputMode="url" placeholder="portal.acme.com" value={value} onChange={event => onChange(event.target.value)} />
        </Field>
    )
}
