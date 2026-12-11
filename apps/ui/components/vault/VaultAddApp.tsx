'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ScrollFade } from '@rerun/ui/primitives'
import type { VaultListing } from '@rerun/contracts'

import { vaultCatalogAction } from '@/app/api/_actions/vault.actions'
import type { VaultCatalogApp } from '@/app/api/_services/vault-install.service'
import type { AppSlug } from '@/lib/apps/types'
import { ServiceConfigForm } from '@/components/services/ServiceConfigForm'
import type { ConnectionTestState } from '@/components/services/ConnectionTestSteps'
import { ServiceSetupDriverProvider } from '@/components/services/service-setup-driver'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { PanelScroller } from '@/components/ui/panel-list'
import { PanelRow } from '@/components/ui/panel-row'
import { Skeleton } from '@/components/ui/skeleton'
import { useErrorText } from '@/hooks/useErrorText'
import { useLoadMoreOnScroll } from '@/hooks/useLoadMoreOnScroll'
import { ChevronRightIcon, SearchIcon } from '@/lib/icons'
import { serviceIconProps } from '@/lib/services/icons'
import { Segmented } from '@/components/ui/segmented'
import { CatalogAppTitle, CatalogSearchBar, FilteredOutNotice, usePremiumFilterOffered } from '@/components/services/ThirdPartyFilter'
import { NO_CATALOG_FILTERS, passesCatalogFilters } from '@/lib/services/catalog-filters'
import { vaultSetupDriver, type VaultSetupState } from './vault-setup-driver'
import { VaultAddMcp, VaultAddSecret } from './VaultAddOther'

export type VaultAddKind = 'app' | 'mcp' | 'secret'

const SEARCH_DELAY_MS = 250
// The catalog is read whole, but drawn a page at a time: its few hundred rows mounted at once froze
// the page on modest machines (RER-1004).
const CATALOG_PAGE = 60

// Adding an app to the Vault: pick it in the catalog, then sign in or type its key once. Who uses it is
// picked next, on the entry itself.
// The empty Vault opens it on an app already picked, or on the MCP or secret form.
// A paid app's sign-in, slots and billing stay in its own window: `onPaidApp` opens it.
type Props = {
    kind: VaultAddKind
    onKind: (kind: VaultAddKind) => void
    onPick: (app: VaultCatalogApp) => void
    onAdded: (itemId: string) => Promise<void>
    onChanged: () => Promise<void>
    onPaidApp: (slug: AppSlug) => void
}

// The first page of the Add flow: what to add. The panel holds the page and draws the header, so the
// app picked here opens one level deeper.
export function VaultAddApp({ kind, onKind, onPick, onAdded, onChanged, onPaidApp }: Props) {
    const t = useTranslations('vault')

    return (
        <div className="flex h-full flex-col">
            <div className="border-b px-3 pt-3">
                <Segmented
                    className="mb-3 w-full"
                    value={kind}
                    onChange={onKind}
                    options={[
                        { value: 'app', label: t('groups.apps') },
                        { value: 'mcp', label: t('addPage.mcp') },
                        { value: 'secret', label: t('addPage.secret') },
                    ]}
                />
            </div>
            {kind === 'app' ? (
                <VaultCatalog onPick={app => (app.paidApp ? onPaidApp(app.paidApp) : onPick(app))} />
            ) : (
                <PanelScroller className="p-4">{kind === 'mcp' ? <VaultAddMcp onAdded={onAdded} onChanged={onChanged} /> : <VaultAddSecret onAdded={onAdded} />}</PanelScroller>
            )}
        </div>
    )
}

function VaultCatalog({ onPick }: { onPick: (app: VaultCatalogApp) => void }) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const [query, setQuery] = useState('')
    const [apps, setApps] = useState<VaultCatalogApp[] | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [filters, setFilters] = useState(NO_CATALOG_FILTERS)
    const [limit, setLimit] = useState(CATALOG_PAGE)
    const premiumOffered = usePremiumFilterOffered()
    const shown = apps && apps.filter(app => passesCatalogFilters(filters, { thirdParty: app.thirdParty, premium: !!app.paidApp }))
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const sentinelRef = useRef<HTMLDivElement | null>(null)
    const loadMore = useCallback(() => setLimit(drawn => drawn + CATALOG_PAGE), [])
    useLoadMoreOnScroll({ sentinelRef, rootRef: scrollRef, enabled: !error && !!shown && limit < shown.length, loaded: limit, loadMore })

    function search(next: string) {
        setQuery(next)
        setLimit(CATALOG_PAGE)
    }

    function filter(next: typeof filters) {
        setFilters(next)
        setLimit(CATALOG_PAGE)
    }

    useEffect(() => {
        let cancelled = false
        const timer = setTimeout(
            () =>
                void vaultCatalogAction(query).then(res => {
                    if (cancelled) return
                    if (res.ok) {
                        setApps(res.result)
                        setError(null)
                    } else setError(errorText(res))
                }),
            query ? SEARCH_DELAY_MS : 0,
        )
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [query, errorText])

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="border-b p-3">
                <CatalogSearchBar filters={filters} onFilters={filter} premium={premiumOffered}>
                    <div className="relative">
                        <SearchIcon className="pointer-events-none absolute top-1/2 start-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input autoFocus value={query} onChange={e => search(e.target.value)} placeholder={t('addPage.search')} className="ps-8" aria-label={t('addPage.search')} />
                    </div>
                </CatalogSearchBar>
            </div>
            <ScrollFade scrollRef={scrollRef} className="min-h-0 flex-1 p-3">
                <div className="space-y-1.5">
                    {error ? (
                        <p className="py-6 text-center text-sm text-muted-foreground">{error}</p>
                    ) : shown === null ? (
                        Array.from({ length: 6 }, (_, i) => (
                            <div key={i} className="flex items-center gap-3 rounded-md border p-3">
                                <Skeleton className="size-8 rounded-md" />
                                <div className="flex-1 space-y-1.5">
                                    <Skeleton className="h-3.5 w-24" />
                                    <Skeleton className="h-2.5 w-48" />
                                </div>
                            </div>
                        ))
                    ) : shown.length === 0 ? (
                        apps?.length ? (
                            <FilteredOutNotice count={apps.length} onClear={() => setFilters(NO_CATALOG_FILTERS)} />
                        ) : (
                            <p className="py-6 text-center text-sm text-muted-foreground">{t('noMatch')}</p>
                        )
                    ) : (
                        <>
                            {shown.slice(0, limit).map(app => (
                                <PanelRow
                                    key={app.slug}
                                    onClick={() => onPick(app)}
                                    leading={<Icon {...serviceIconProps(app.icon, app.category)} size="sm" />}
                                    title={<CatalogAppTitle name={app.name} thirdParty={app.thirdParty} premium={!!app.paidApp} />}
                                    description={app.summary}
                                    actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
                                />
                            ))}
                            <div ref={sentinelRef} className="h-px" />
                        </>
                    )}
                </div>
            </ScrollFade>
        </div>
    )
}

// The name the next account of an app takes: "Gmail 2" once the Vault holds a Gmail.
export function vaultAppTitle(app: VaultCatalogApp, listing: VaultListing): string {
    const sameApp = listing.entries.filter(entry => entry.slug === app.slug).length
    return sameApp > 0 && app.multiInstance ? `${app.name} ${sameApp + 1}` : app.name
}

// `setup` is held by the panel, whose header goes back: an entry the form already stored (kept through
// an outage) opens on the way back, so it is never added twice.
export function VaultAppSetup({ app, setup, onAdded, onTestChange }: { app: VaultCatalogApp; setup: VaultSetupState; onAdded: (itemId: string) => Promise<void>; onTestChange: (state: ConnectionTestState | null) => void }) {
    const driver = useMemo(() => vaultSetupDriver(setup, app.name), [setup, app.name])

    return (
        <PanelScroller className="p-4">
            <ServiceSetupDriverProvider value={driver}>
                <ServiceConfigForm vault agentId="" slug={app.slug} name={app.name} authMethods={app.authMethods} onTestChange={onTestChange} onInstalled={key => void onAdded(key)} />
            </ServiceSetupDriverProvider>
        </PanelScroller>
    )
}
