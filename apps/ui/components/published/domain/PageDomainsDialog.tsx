'use client'

import { useTranslations } from 'next-intl'
import { useState, type FormEvent } from 'react'

import { AddButton, EmptyPitch } from '@/components/connections/AiProvidersPanel'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { PanelDialogContent } from '@/components/dialogs/PanelDialogContent'
import { Button } from '@/components/ui/button'
import { CopyIconButton } from '@/components/ui/copy-icon-button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { PanelScroller } from '@/components/ui/panel-list'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSteps } from '@/components/ui/panel-steps'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { GlobeIcon, PlusIcon } from '@/lib/icons'
import type { WorkspaceDomain } from '@/lib/published/page-domain'

import { DomainNameField, PageDomainStatusText, PageDomainTimeline } from './PageDomainSetup'

export type PublishedPageOption = { slug: string; title: string }

type Page = { kind: 'list' } | { kind: 'add' } | { kind: 'domain'; hostname: string }

type PageDomainsDialogProps = {
    open: boolean
    onOpenChange: (open: boolean) => void
    domains: WorkspaceDomain[]
    pages: PublishedPageOption[]
    checkingId: string | null
    // Why this person may only look: not an admin, no subscription.
    blockReason?: string
    // Each resolves to whether it went through.
    onAdd: (hostname: string, slug: string) => Promise<boolean>
    onCheck: (id: string) => void
    onRemove: (id: string) => Promise<boolean>
    onChangePage: (id: string, slug: string) => Promise<boolean>
}

// The domains of the workspace, each pointed at one of its published pages: a list, then a domain's
// records and page, or the form that adds one.
export function PageDomainsDialog({ open, onOpenChange, domains, pages, checkingId, blockReason, onAdd, onCheck, onRemove, onChangePage }: PageDomainsDialogProps) {
    const t = useTranslations('published.domain.workspace')
    const [page, setPage] = useState<Page>({ kind: 'list' })
    const taken = new Set(domains.flatMap(entry => (entry.page ? [entry.page.slug] : [])))
    const free = pages.filter(option => !taken.has(option.slug))
    const addReason = blockReason ?? (free.length === 0 ? t(pages.length === 0 ? 'noPages' : 'allPagesTaken') : undefined)
    const opened = page.kind === 'domain' ? domains.find(entry => entry.domain.hostname === page.hostname) : undefined
    const current: Page = page.kind === 'domain' && !opened ? { kind: 'list' } : page
    const toList = () => setPage({ kind: 'list' })

    const close = (next: boolean) => {
        if (!next) setPage({ kind: 'list' })
        onOpenChange(next)
    }

    const header =
        current.kind === 'add'
            ? { icon: PlusIcon, title: t('add'), description: t('addDescription'), onBack: toList, backLabel: t('title') }
            : current.kind === 'domain' && opened
              ? { icon: GlobeIcon, title: opened.domain.hostname, description: opened.page ? t('opens', { title: opened.page.title }) : t('noPage'), onBack: toList, backLabel: t('title') }
              : {
                    icon: GlobeIcon,
                    title: t('title'),
                    description: t('description'),
                    actions: domains.length > 0 && (
                        <TooltipDisabledReason reason={addReason}>
                            <AddButton label={t('add')} disabled={!!addReason} onClick={() => setPage({ kind: 'add' })} />
                        </TooltipDisabledReason>
                    ),
                }
    const stepKey = current.kind === 'domain' ? `domain:${current.hostname}` : current.kind

    return (
        <Dialog open={open} onOpenChange={close}>
            <PanelDialogContent className="sm:h-[min(40rem,88dvh)] sm:max-w-xl">
                <DialogHeaderBar {...header} page={{ key: stepKey, depth: current.kind === 'list' ? 0 : 1 }} />
                <PanelSteps stepKey={stepKey} depth={current.kind === 'list' ? 0 : 1}>
                    {current.kind === 'add' ? (
                        <AddDomain pages={free} onCancel={toList} onAdd={async (hostname, slug) => (await onAdd(hostname, slug)) && (setPage({ kind: 'domain', hostname }), true)} />
                    ) : current.kind === 'domain' && opened ? (
                        <DomainDetail
                            entry={opened}
                            pages={pages.filter(option => !taken.has(option.slug) || option.slug === opened.page?.slug)}
                            checking={checkingId === opened.id}
                            blockReason={blockReason}
                            onCheck={() => onCheck(opened.id)}
                            onChangePage={slug => onChangePage(opened.id, slug)}
                            onRemove={async () => (await onRemove(opened.id)) && toList()}
                        />
                    ) : (
                        <PanelScroller className="space-y-1.5 p-4">
                            {domains.length === 0 ? (
                                <EmptyPitch
                                    text={t('empty')}
                                    actions={
                                        <TooltipDisabledReason reason={addReason}>
                                            <AddButton label={t('add')} disabled={!!addReason} onClick={() => setPage({ kind: 'add' })} />
                                        </TooltipDisabledReason>
                                    }
                                />
                            ) : (
                                domains.map(entry => (
                                    <PanelRow
                                        key={entry.id}
                                        leading={<GlobeIcon className="size-4 shrink-0 text-muted-foreground" />}
                                        title={<span className="font-mono font-normal">{entry.domain.hostname}</span>}
                                        description={entry.page ? t('opens', { title: entry.page.title }) : t('noPage')}
                                        meta={<PageDomainStatusText status={entry.domain.status} />}
                                        onClick={() => setPage({ kind: 'domain', hostname: entry.domain.hostname })}
                                    />
                                ))
                            )}
                        </PanelScroller>
                    )}
                </PanelSteps>
            </PanelDialogContent>
        </Dialog>
    )
}

function PageSelect({ id, value, pages, disabled, onChange }: { id: string; value: string; pages: PublishedPageOption[]; disabled?: boolean; onChange: (slug: string) => void }) {
    const t = useTranslations('published.domain.workspace')
    return (
        <Field label={t('page')} htmlFor={id}>
            <Select value={value} onValueChange={onChange} disabled={disabled}>
                <SelectTrigger id={id} className="w-full">
                    <SelectValue placeholder={t('pagePlaceholder')} />
                </SelectTrigger>
                <SelectContent position="popper">
                    {pages.map(option => (
                        <SelectItem key={option.slug} value={option.slug}>
                            {option.title}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </Field>
    )
}

function AddDomain({ pages, onCancel, onAdd }: { pages: PublishedPageOption[]; onCancel: () => void; onAdd: (hostname: string, slug: string) => Promise<boolean> }) {
    const t = useTranslations('published.domain')
    const tCommon = useTranslations('common')
    const [typed, setTyped] = useState('')
    const [slug, setSlug] = useState('')
    const [sending, setSending] = useState(false)
    const hostname = typed.trim().toLowerCase()
    const ready = !!hostname && !!slug

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        if (!ready || sending) return
        setSending(true)
        await onAdd(hostname, slug)
        setSending(false)
    }

    return (
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
            <PanelScroller className="space-y-4 p-4">
                <DomainNameField id="page-domain-name" value={typed} onChange={setTyped} />
                <PageSelect id="page-domain-page" value={slug} pages={pages} onChange={setSlug} />
                <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="outline" onClick={onCancel} className="max-sm:flex-1">
                        {tCommon('cancel')}
                    </Button>
                    <Button type="submit" loading={sending} disabled={!ready} className="max-sm:flex-1">
                        {t('continue')}
                    </Button>
                </div>
            </PanelScroller>
        </form>
    )
}

type DomainDetailProps = {
    entry: WorkspaceDomain
    pages: PublishedPageOption[]
    checking: boolean
    blockReason?: string
    onCheck: () => void
    onChangePage: (slug: string) => Promise<boolean>
    onRemove: () => Promise<unknown>
}

function DomainDetail({ entry, pages, checking, blockReason, onCheck, onChangePage, onRemove }: DomainDetailProps) {
    const t = useTranslations('published.domain')
    const tRow = useTranslations('published.row')
    const [confirming, setConfirming] = useState(false)
    const [moving, setMoving] = useState(false)
    const { domain, page } = entry
    const live = domain.status === 'active' && page !== null
    const address = `https://${domain.hostname}`

    const changePage = async (slug: string) => {
        if (slug === page?.slug) return
        setMoving(true)
        await onChangePage(slug)
        setMoving(false)
    }

    const pageField = (
        <TooltipDisabledReason reason={blockReason}>
            <div>
                <PageSelect id="page-domain-detail-page" value={page?.slug ?? ''} pages={pages} disabled={!!blockReason || moving} onChange={slug => void changePage(slug)} />
            </div>
        </TooltipDisabledReason>
    )

    return (
        <PanelScroller className="space-y-6 p-4">
            {domain.status === 'active' ? (
                <>
                    <div className="flex min-h-8 items-center justify-between gap-3">
                        <PageDomainStatusText status={domain.status} />
                        {live && (
                            <span className="flex min-w-0 items-center gap-1">
                                <a href={address} target="_blank" rel="noreferrer" className="truncate font-mono text-xs text-muted-foreground hover:text-foreground">
                                    {address}
                                </a>
                                <CopyIconButton value={address} label={tRow('copyLink')} />
                            </span>
                        )}
                    </div>
                    {pageField}
                </>
            ) : (
                <PageDomainTimeline domain={domain} pageField={pageField} checking={checking} blockReason={blockReason} onCheck={onCheck} />
            )}
            <div className="flex justify-end border-t border-border pt-4">
                <TooltipDisabledReason reason={blockReason}>
                    <Button variant="destructive" size="sm" disabled={!!blockReason} onClick={() => setConfirming(true)}>
                        {t('disconnect')}
                    </Button>
                </TooltipDisabledReason>
            </div>
            <ConfirmDialog
                open={confirming}
                onOpenChange={setConfirming}
                title={t('disconnectConfirm.title', { hostname: domain.hostname })}
                description={page?.defaultHostname ? t('disconnectConfirm.description', { hostname: domain.hostname, fallback: page.defaultHostname }) : t('disconnectConfirm.descriptionNoPage', { hostname: domain.hostname })}
                confirmLabel={t('disconnectConfirm.confirm')}
                onConfirm={() => (setConfirming(false), void onRemove())}
            />
        </PanelScroller>
    )
}
