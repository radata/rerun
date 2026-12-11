'use client'

import { useBrand } from '@/components/brand/BrandProvider'
import { FOREMAN_AGENT_ID, FOREMAN_DISPLAY_NAME, hasChiefOfStaff, VAULT_ACCOUNT_LABEL_MAX, VAULT_ENTRY_NAME_MAX, vaultAccountLabel, type VaultEntryView, type VaultListing } from '@rerun/contracts'
import { useRenameField } from '@rerun/ui/forms'
import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { startKickoffAction } from '@/app/api/_actions/chat.actions'
import { attachVaultEntryAction, deleteVaultEntryAction, detachVaultEntryAction, markVaultEntryAuthorizedAction, renameVaultEntryAction, setVaultEntryCoworkersAction, shareVaultEntryAction, vaultCatalogAction, vaultEntryUsageAction } from '@/app/api/_actions/vault.actions'
import { McpOAuthAuthorize } from '@/components/agent/McpOAuthAuthorize'
import { Group } from '@/components/connections/AiProvidersPanel'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { ComposioConnect } from '@/components/services/ComposioConnect'
import { ManagedConnect } from '@/components/services/ManagedConnect'
import { ServiceConfigForm } from '@/components/services/ServiceConfigForm'
import { ConnectionTestBadge, type ConnectionTestState } from '@/components/services/ConnectionTestSteps'
import { ServiceSetupDriverProvider } from '@/components/services/service-setup-driver'
import { openPendingSignInPopup } from '@/components/services/sign-in-popup'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { PanelScroller } from '@/components/ui/panel-list'
import { Spinner } from '@/components/ui/spinner'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { PencilIcon, Trash2Icon } from '@/lib/icons'
import type { AuthMethodSummary } from '@/lib/services/types'
import { cn } from '@/lib/utils'
import { neverSignedIn } from '@/lib/vault/health'
import { useBoardStore } from '@/stores/board.store'
import { useForemanStore } from '@/stores/foreman.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { showsConnectionHealth, VaultConnectionHealth, type VaultHealthRun } from './VaultConnectionHealth'
import { VaultCoworkersGroup } from './VaultCoworkersGroup'
import { VaultMcpServerGroup } from './VaultMcpServerGroup'
import { VaultStatusBadge } from './VaultPanel'
import { vaultSetupDriver } from './vault-setup-driver'

// `signIn` and `onTestChange` are held by the panel, whose header shows the status and Reconnect.
type Props = {
    entry: VaultEntryView
    listing: VaultListing
    signIn: SignInAttempt | null
    onSignIn: (attempt: SignInAttempt | null) => void
    onTestChange: (state: ConnectionTestState | null) => void
    onBack: () => void
    onChanged: () => Promise<void>
    health?: VaultHealthRun
}

// One entry of the Vault: where its sign-in stands, who uses it, and Delete in the footer.
export function VaultEntryDetail({ entry, listing, signIn, onSignIn, onTestChange, onBack, onChanged, health }: Props) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const [busy, setBusy] = useState(false)

    const run = async (action: () => Promise<{ ok: true } | { ok: false; error: string; code?: string }>) => {
        setBusy(true)
        const res = await action()
        if (!res.ok) toast.error(errorText(res as never, t('errors.changeFailed')))
        await onChanged()
        setBusy(false)
    }

    const signInKind = signInKindOf(entry)
    const deleted = async () => {
        onBack()
        await onChanged()
    }
    const everyoneReason = !listing.isAdmin ? t('reasons.adminOnly') : entry.app ? t('reasons.paidAppEveryone') : undefined

    return (
        <div className="flex h-full flex-col">
            <PanelScroller className="space-y-6 p-4">
                <SignInSection entry={entry} kind={signInKind} canAdd={listing.canAdd} signIn={signIn} onSignIn={onSignIn} onChanged={onChanged} onTestChange={onTestChange} />

                <VaultMcpServerGroup entry={entry} editReason={changeReason(entry, t)} onChanged={onChanged} />

                {health && showsConnectionHealth(entry) && <VaultConnectionHealth entry={entry} {...health} />}

                <VaultCoworkersGroup
                    coworkers={listing.coworkers}
                    isOn={coworker => entry.sharedWithAll || entry.agentIds.includes(coworker.engineAgentId)}
                    onToggle={(coworker, on) => void run(() => (on ? attachVaultEntryAction(entry.id, coworker.id) : detachVaultEntryAction(entry.id, coworker.id)))}
                    onToggleMany={(coworkers, on) => void run(() => setVaultEntryCoworkersAction(entry.id, coworkers.map(coworker => coworker.id), on))}
                    everyone={entry.sharedWithAll}
                    everyoneReason={everyoneReason}
                    onEveryone={on => void run(() => shareVaultEntryAction(entry.id, on))}
                    hiddenCoworkers={entry.hiddenCoworkers}
                    busy={busy}
                />

                {entry.envKeys.length > 0 && <VariablesGroup entry={entry} onChanged={onChanged} onTestChange={onTestChange} />}
            </PanelScroller>
            <div className="flex shrink-0 justify-end border-t px-4 py-3">
                <DeleteEntry entry={entry} isAdmin={listing.isAdmin} onDeleted={deleted} />
            </div>
        </div>
    )
}

// The header of an entry: its status (or the key test under way) and Reconnect on the right, and for
// an app account the account's name under the app's, with the pencil that renames it in place. An
// emptied field gives it back the name its connection reported.
export function VaultEntryActions({ entry, listing, test, signIn, onSignIn }: { entry: VaultEntryView; listing: VaultListing; test: ConnectionTestState | null; signIn: SignInAttempt | null; onSignIn: (attempt: SignInAttempt) => void }) {
    const signInKind = signInKindOf(entry)
    return (
        <>
            {/* A narrow header has no room for both: the connection's state is on the page, in its ladder. */}
            <span className={cn('contents', showsConnectionHealth(entry) && 'max-sm:hidden')}>{test ? <ConnectionTestBadge state={test} /> : <VaultStatusBadge entry={entry} />}</span>
            {signInKind && entry.status !== 'needs_auth' && !signIn && !asksMoreScopes(entry) && <ReconnectButton entry={entry} kind={signInKind} canAdd={listing.canAdd} onSignIn={onSignIn} />}
        </>
    )
}

type EntryRenameProps = { entry: VaultEntryView; listing: VaultListing; onChanged: () => Promise<void> }

export function VaultEntrySubtitle({ entry, listing, onChanged }: EntryRenameProps) {
    const t = useTranslations('vault')
    const rename = useEntryRename(entry, onChanged)
    if (entry.kind !== 'service') return entry.label || entry.envKeys.join(', ') || null
    const label = vaultAccountLabel(entry)
    const reason = !listing.canRename ? t('reasons.updateBox') : changeReason(entry, t)

    const save = (name: string) => (!name && !entry.customLabel ? rename.stop() : rename.save(name || null))

    if (rename.editing) return <EntryNameField size="subtitle" name={label ?? ''} label={t('detail.accountName')} placeholder={entry.label ?? t('detail.namePlaceholder')} maxLength={VAULT_ACCOUNT_LABEL_MAX} allowEmpty busy={rename.saving} onSubmit={name => void save(name)} onCancel={rename.stop} />
    return (
        <span className="flex min-w-0 items-center gap-1">
            {label ? <span className="truncate">{label}</span> : <span className="truncate opacity-70">{t('detail.namePlaceholder')}</span>}
            <RenamePencil label={t('detail.rename')} reason={reason} size="subtitle" onClick={rename.start} />
        </span>
    )
}

// A secret is known by its own name, so its pencil sits on the title; every other entry keeps its
// app's name, or the one its server was added under.
export function VaultEntryTitle({ entry, onChanged }: Omit<EntryRenameProps, 'listing'>) {
    const t = useTranslations('vault')
    const rename = useEntryRename(entry, onChanged)
    if (entry.kind !== 'secret') return entry.name

    if (rename.editing) return <EntryNameField size="title" name={entry.name} label={t('detail.secretName')} placeholder={entry.name} maxLength={VAULT_ENTRY_NAME_MAX} busy={rename.saving} onSubmit={name => void rename.save(name)} onCancel={rename.stop} />
    return (
        <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">{entry.name}</span>
            <RenamePencil label={t('detail.renameSecret')} reason={changeReason(entry, t)} size="title" onClick={rename.start} />
        </span>
    )
}

function changeReason(entry: VaultEntryView, t: (key: 'reasons.adminOnly' | 'reasons.manageBox') => string): string | undefined {
    if (entry.canChange) return undefined
    return entry.sharedWithAll ? t('reasons.adminOnly') : t('reasons.manageBox')
}

function useEntryRename(entry: VaultEntryView, onChanged: () => Promise<void>) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const [editing, setEditing] = useState(false)
    const [saving, setSaving] = useState(false)
    return {
        editing,
        saving,
        start: () => setEditing(true),
        stop: () => setEditing(false),
        save: async (name: string | null) => {
            setSaving(true)
            const res = await renameVaultEntryAction(entry.id, name)
            if (!res.ok) toast.error(errorText(res as never, t('errors.changeFailed')))
            await onChanged()
            setSaving(false)
            setEditing(false)
        },
    }
}

const NAME_SIZES = {
    title: { pencil: 'size-6', icon: 'size-3.5', field: 'h-6', spinner: 'size-3.5' },
    subtitle: { pencil: 'size-5', icon: 'size-3', field: 'h-5 text-xs', spinner: 'size-3' },
}

function RenamePencil({ label, reason, size, onClick }: { label: string; reason: string | undefined; size: keyof typeof NAME_SIZES; onClick: () => void }) {
    return (
        <TooltipDisabledReason reason={reason} className="shrink-0">
            <Button aria-label={label} title={reason ? undefined : label} variant="ghost" size="icon-xs" className={cn(NAME_SIZES[size].pencil, 'shrink-0 text-muted-foreground')} disabled={!!reason} onClick={onClick}>
                <PencilIcon className={NAME_SIZES[size].icon} />
            </Button>
        </TooltipDisabledReason>
    )
}

type EntryNameFieldProps = { name: string; label: string; placeholder: string; maxLength: number; allowEmpty?: boolean; busy: boolean; size: keyof typeof NAME_SIZES; onSubmit: (name: string) => void; onCancel: () => void }

function EntryNameField({ name, label, placeholder, maxLength, allowEmpty = false, busy, size, onSubmit, onCancel }: EntryNameFieldProps) {
    const { inputProps } = useRenameField({ name, onSubmit, onCancel, busy, allowEmpty })
    return (
        <span className={cn('flex items-center gap-1 rounded-md bg-background pe-1.5 ps-1.5 ring-1 ring-primary ring-inset', NAME_SIZES[size].field)}>
            <input {...inputProps} data-vault-entry-name aria-label={label} placeholder={placeholder} maxLength={maxLength} readOnly={busy} className="min-w-0 flex-1 bg-transparent outline-none selection:bg-foreground/20 read-only:opacity-60" />
            {busy && <Spinner className={cn(NAME_SIZES[size].spinner, 'text-muted-foreground')} />}
        </span>
    )
}

type SignInKind = 'oauth' | 'brokered'
// The sign-in under way, and the window its click opened when Rerun brokers it.
export type SignInAttempt = { popup: Window | null }

const isNotSetUp = (entry: VaultEntryView) => entry.status === 'needs_config' && !!entry.slug

// A call was refused for a scope the sign-in did not grant: the next one asks for it too (RER-710).
const asksMoreScopes = (entry: VaultEntryView) => entry.status === 'active' && (entry.oauth?.missingScopes?.length ?? 0) > 0

function signInKindOf(entry: VaultEntryView): SignInKind | null {
    if (isNotSetUp(entry)) return null
    if (entry.oauth) return 'oauth'
    return entry.managed || entry.composio ? 'brokered' : null
}

// A browser only lets the click itself open a window: a brokered sign-in opens its own here.
function ReconnectButton({ entry, kind, canAdd, onSignIn }: { entry: VaultEntryView; kind: SignInKind; canAdd: boolean; onSignIn: (attempt: SignInAttempt) => void }) {
    const t = useTranslations('vault')
    const tServices = useTranslations('services')
    const reason = kind === 'brokered' && !canAdd ? t('reasons.manageAny') : undefined
    return (
        <TooltipDisabledReason reason={reason} className="shrink-0">
            <Button
                size="xs"
                variant="outline"
                className="shrink-0"
                disabled={!!reason}
                onClick={() => onSignIn({ popup: kind === 'brokered' ? openPendingSignInPopup(entry.name, tServices('signInPopup.connecting', { name: entry.name })) : null })}
            >
                {t('detail.reconnect')}
            </Button>
        </TooltipDisabledReason>
    )
}

type SignInSectionProps = { entry: VaultEntryView; kind: SignInKind | null; canAdd: boolean; signIn: SignInAttempt | null; onSignIn: (attempt: SignInAttempt | null) => void; onChanged: () => Promise<void>; onTestChange: (state: ConnectionTestState | null) => void }

function SignInSection({ entry, kind, canAdd, signIn, onSignIn, onChanged, onTestChange }: SignInSectionProps) {
    const t = useTranslations('vault')
    const errorText = useErrorText()

    // The one coworker that uses the entry, or else the Chief of Staff where there is one, picks the app up in its browser.
    const coworkers = entry.coworkers.filter(coworker => coworker.id !== FOREMAN_AGENT_ID)
    const helper = coworkers.length === 1 ? coworkers[0] : null
    const chiefOfStaff = hasChiefOfStaff(useBrand())
    const askHelper = async (prompt: string) => {
        if (!helper) {
            useWorkspaceSettingsStore.getState().setPanel(null)
            useForemanStore.getState().askForeman(prompt)
            return
        }
        const res = await startKickoffAction(helper.id, { kickoff: prompt })
        if (!res.ok) {
            toast.error(errorText(res))
            return
        }
        useWorkspaceSettingsStore.getState().setPanel(null)
        const board = useBoardStore.getState()
        board.openAgentChat(helper.id)
        board.setPendingOpenSession({ agentId: helper.id, sessionId: res.sessionId, runId: res.runId })
    }

    if (isNotSetUp(entry)) {
        return (
            <Alert>
                <AlertDescription className="space-y-3">
                    <p>{t('detail.notSetUp', { name: entry.name })}</p>
                    <SetupForm entry={entry} onDone={onChanged} onTestChange={onTestChange} />
                </AlertDescription>
            </Alert>
        )
    }

    const signedOut = entry.status === 'needs_auth'
    const moreScopes = asksMoreScopes(entry) ? (entry.oauth?.missingScopes ?? []) : []
    if (!kind || (!signedOut && !signIn && moreScopes.length === 0)) return null
    if (kind === 'brokered' && signIn) return <BrokeredSignIn entry={entry} popup={signIn.popup} onSignIn={onSignIn} onChanged={onChanged} />
    return (
        <Alert variant={signedOut || moreScopes.length > 0 ? 'warning' : 'default'}>
            <AlertDescription className="space-y-3">
                {signedOut && <p>{neverSignedIn(entry) ? t('detail.signInRequired', { name: entry.name }) : t('detail.signedOut', { name: entry.name })}</p>}
                {moreScopes.length > 0 && (
                    <div className="space-y-2">
                        <p>{t('detail.moreScopes', { name: entry.name, count: moreScopes.length })}</p>
                        <div className="flex flex-wrap gap-1.5">
                            {moreScopes.map(scope => (
                                <code key={scope} className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                                    {scope}
                                </code>
                            ))}
                        </div>
                    </div>
                )}
                {kind === 'oauth' && entry.oauth ? (
                    <McpOAuthAuthorize
                        url={entry.oauth.url}
                        agentId=""
                        vaultItemId={entry.id}
                        serverName={entry.oauth.serverName}
                        askCoworker={helper || chiefOfStaff ? { app: entry.name, name: helper?.name ?? FOREMAN_DISPLAY_NAME, send: prompt => void askHelper(prompt) } : undefined}
                        onAuthorized={async () => {
                            await markVaultEntryAuthorizedAction(entry.id)
                            onSignIn(null)
                            await onChanged()
                        }}
                    />
                ) : (
                    <ReconnectButton entry={entry} kind={kind} canAdd={canAdd} onSignIn={onSignIn} />
                )}
            </AlertDescription>
        </Alert>
    )
}

// A managed or Composio account signed in again, once for every coworker using it. The click opened the
// window and this starts the sign-in, whose callback turns the entry active.
function BrokeredSignIn({ entry, popup, onSignIn, onChanged }: { entry: VaultEntryView; popup: Window | null; onSignIn: (attempt: SignInAttempt | null) => void; onChanged: () => Promise<void> }) {
    const connect = {
        agentId: '',
        vaultItemId: entry.id,
        instanceKey: entry.id,
        name: entry.name,
        autoStart: true,
        pendingPopup: popup,
        onAuthorized: async () => {
            await onChanged()
            onSignIn(null)
        },
    }
    return entry.managed ? <ManagedConnect {...connect} provider={entry.managed.provider} serverName={entry.managed.serverName} /> : <ComposioConnect {...connect} />
}

// A catalog app connected with a key: nothing signs it in again, so its form typed anew is how a
// wrong or expired key is changed, for every coworker using it, the entry and its variables kept.
const changesCredentials = (entry: VaultEntryView) => entry.kind === 'service' && !!entry.slug && entry.status === 'active' && !entry.oauth && !entry.managed && !entry.composio && !entry.app

function VariablesGroup({ entry, onChanged, onTestChange }: { entry: VaultEntryView; onChanged: () => Promise<void>; onTestChange: (state: ConnectionTestState | null) => void }) {
    const t = useTranslations('vault')
    const tCommon = useTranslations('common')
    const [editing, setEditing] = useState(false)
    const [testing, setTesting] = useState(false)
    const reason = changeReason(entry, t)
    // Whatever was sent may already have changed the entry: closing reads it again.
    const cancel = async () => {
        setEditing(false)
        onTestChange(null)
        await onChanged()
    }
    const change = changesCredentials(entry) && (
        <TooltipDisabledReason reason={reason} className="shrink-0">
            <Button size="xs" variant="outline" disabled={!!reason || testing} onClick={editing ? () => void cancel() : () => setEditing(true)}>
                {editing ? tCommon('cancel') : t('detail.changeCredentials')}
            </Button>
        </TooltipDisabledReason>
    )
    // A key the app refuses is not kept: the hub empties the entry, which then shows as not set up.
    const report = (state: ConnectionTestState | null) => {
        setTesting(state?.phase === 'testing')
        onTestChange(state)
        if (state?.phase === 'done' && state.problem && state.problem !== 'outage') void onChanged()
    }
    const done = async () => {
        setEditing(false)
        await onChanged()
    }
    return (
        <Group title={t('detail.variables')} addMenu={change || undefined}>
            <div className="flex flex-wrap gap-1.5">
                {entry.envKeys.map(key => (
                    <code key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                        {key}
                    </code>
                ))}
            </div>
            {editing && (
                <div className="pt-2">
                    <SetupForm entry={entry} onDone={done} onTestChange={report} />
                </div>
            )}
        </Group>
    )
}

// The install form of the entry's app, filled in again with what the entry kept of it: its sign-in
// methods come from the catalog.
function SetupForm({ entry, onDone, onTestChange }: { entry: VaultEntryView; onDone: () => Promise<void>; onTestChange: (state: ConnectionTestState | null) => void }) {
    const [methods, setMethods] = useState<AuthMethodSummary[] | null>(null)
    const driver = useMemo(() => vaultSetupDriver({ itemId: entry.id, agentIds: [], onItem: () => {} }, entry.name), [entry.id, entry.name])

    useEffect(() => {
        let cancelled = false
        void vaultCatalogAction(entry.slug ?? '').then(res => {
            if (!cancelled) setMethods(res.ok ? (res.result.find(app => app.slug === entry.slug)?.authMethods ?? []) : [])
        })
        return () => {
            cancelled = true
        }
    }, [entry.slug])

    if (!methods || methods.length === 0) return null
    return (
        <ServiceSetupDriverProvider value={driver}>
            <ServiceConfigForm vault agentId="" slug={entry.slug ?? ''} instanceKey={entry.id} name={entry.name} authMethods={methods} initialMethodId={entry.authMethodId} initialValues={entry.config} onTestChange={onTestChange} onInstalled={() => void onDone()} />
        </ServiceSetupDriverProvider>
    )
}

function DeleteEntry({ entry, isAdmin, onDeleted }: { entry: VaultEntryView; isAdmin: boolean; onDeleted: () => Promise<void> }) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const [open, setOpen] = useState(false)
    const [loses, setLoses] = useState<string | null>(null)
    const [pending, setPending] = useState(false)

    const ask = async () => {
        setOpen(true)
        setLoses(null)
        const res = await vaultEntryUsageAction(entry.id)
        if (!res.ok) return setLoses('')
        const names = res.result.coworkers.map(c => c.name)
        if (res.result.hidden > 0) names.push(t('detail.hiddenCoworkers', { count: res.result.hidden }))
        setLoses(names.length > 0 ? t('delete.loses', { names: names.join(', ') }) : t('delete.nobody'))
    }

    return (
        <>
            <TooltipDisabledReason reason={isAdmin ? undefined : t('reasons.adminOnly')}>
                <Button size="sm" variant="destructive" disabled={!isAdmin} onClick={() => void ask()}>
                    <Trash2Icon />
                    {t('delete.button')}
                </Button>
            </TooltipDisabledReason>
            <ConfirmDialog
                open={open}
                onOpenChange={setOpen}
                title={t('delete.title', { name: entry.name })}
                description={loses ?? '…'}
                confirmLabel={t('delete.confirm')}
                confirmVariant="destructive"
                pending={pending || loses === null}
                onConfirm={async () => {
                    setPending(true)
                    const res = await deleteVaultEntryAction(entry.id)
                    setPending(false)
                    setOpen(false)
                    if (!res.ok) return void toast.error(errorText(res))
                    toast.success(t('delete.deleted', { name: entry.name }))
                    await onDeleted()
                }}
            />
        </>
    )
}
