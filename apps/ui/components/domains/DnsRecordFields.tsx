'use client'

import { useTranslations } from 'next-intl'
import { Fragment } from 'react'

import { CopyIconButton } from '@/components/ui/copy-icon-button'

export type DnsRecord = { type: 'CNAME' | 'TXT' | 'MX'; name: string; value: string; priority?: number | null }

export function DnsRecordFields({ record }: { record: DnsRecord }) {
    const t = useTranslations('organization.domains.record')
    const cells = [
        { label: t('type'), value: record.type, note: record.priority == null ? null : t('priority', { priority: record.priority }), copy: null },
        { label: t('name'), value: record.name, note: null, copy: t('copyName') },
        { label: t('value'), value: record.value, note: null, copy: t('copyValue') },
    ]
    return (
        <dl className="grid grid-cols-[minmax(0,1fr)] rounded-lg bg-muted/60 max-sm:divide-y max-sm:divide-border sm:grid-cols-[5.5rem_minmax(0,0.8fr)_minmax(0,1fr)]">
            {cells.map(({ label, value, note, copy }) => (
                <div key={label} className="flex min-w-0 items-center gap-1 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                        <dd className="truncate font-mono text-sm" title={value}>
                            {value}
                        </dd>
                        {note && <dd className="truncate text-xs text-muted-foreground">{note}</dd>}
                    </div>
                    {copy && <CopyIconButton value={value} label={copy} />}
                </div>
            ))}
        </dl>
    )
}

// The records of a domain as a table, the way a DNS provider lists them: one header, one line each,
// the name and the value copied on their own, and wrapped rather than cut, after a dot when there is one:
// a verification token never fits on one line. Under `sm` every record stacks its three cells.
export function DnsRecordTable({ records }: { records: DnsRecord[] }) {
    const t = useTranslations('organization.domains.record')
    const columns = 'sm:grid sm:grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1.4fr)]'
    return (
        <div className="overflow-hidden rounded-lg border border-border">
            <div className={`hidden bg-muted/60 px-3 py-2 font-mono text-xs text-muted-foreground ${columns}`}>
                <span>{t('type')}</span>
                <span>{t('name')}</span>
                <span>{t('value')}</span>
            </div>
            {records.map(record => (
                <div key={`${record.type} ${record.name}`} className={`flex flex-col gap-1 border-t border-border px-3 py-2 font-mono text-sm max-sm:[&:nth-child(2)]:border-t-0 sm:items-center sm:gap-3 ${columns}`}>
                    <span className="text-muted-foreground sm:text-foreground">{record.type}</span>
                    <RecordCell value={record.name} copy={t('copyName')} />
                    <RecordCell value={record.value} copy={t('copyValue')} />
                </div>
            ))}
        </div>
    )
}

function RecordCell({ value, copy }: { value: string; copy: string }) {
    return (
        <span className="flex min-w-0 items-center gap-1">
            <span className="min-w-0 [overflow-wrap:anywhere]">
                {value.split('.').map((label, index) => (
                    <Fragment key={index}>
                        {index > 0 && '.'}
                        {index > 0 && <wbr />}
                        {label}
                    </Fragment>
                ))}
            </span>
            <CopyIconButton value={value} label={copy} />
        </span>
    )
}
