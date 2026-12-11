'use client'

import { updateWorkspaceAction } from '@/app/api/_actions/workspace.actions'
import type { WorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu'
import { EditableName } from '@/components/ui/editable-name'
import { useErrorText } from '@/hooks/useErrorText'
import type { RerunCredit } from '@/lib/engine/ai-sources'
import { ChevronsUpDownIcon, SettingsIcon, UsersIcon } from '@/lib/icons'
import { WORKSPACE_NAME_MAX } from '@/lib/naming/workspace-name'
import { cn } from '@/lib/utils'
import { useBillingStore } from '@/stores/billing.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { activeAgentLimitFor, isLifetimePlan } from '@rerun/cloud/billing'
import { CreditMeter } from '@rerun/cloud/billing.client'
import { WorkspaceLogoImage } from '@rerun/ui/chrome'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from 'react'
import { toast } from 'sonner'

type SessionWorkspace = NonNullable<ReturnType<typeof useSession>['workspace']>

type WorkspaceMenuTranslator = ReturnType<typeof useTranslations<'layout.workspaceMenu'>>

function workspaceSummary(workspace: SessionWorkspace, t: WorkspaceMenuTranslator): string {
    const trialing = workspace.subscription_status === 'trialing'
    const agents = trialing ? activeAgentLimitFor(workspace.max_agents, workspace.subscription_status) : workspace.max_agents
    const seats = workspace.max_seats == null ? t('summary.unlimitedSeats') : t('summary.seats', { count: workspace.max_seats })
    const limits = agents == null ? t('summary.limitsUnlimited', { seats }) : t('summary.limits', { agents, seats })
    if (trialing) return t('summary.trial', { limits })
    return isLifetimePlan(workspace) ? t('summary.lifetime', { limits }) : limits
}

// The name sits inside the menu item that opens the list of workspaces: a click, a move or a key on it
// would open that list, take the focus back from the field or feed the menu's typeahead.
const keepFromMenu = (event: SyntheticEvent) => event.stopPropagation()
const keepKeysFromMenu = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') event.stopPropagation()
}

// Escape in the name being edited only gives the edit up. Radix hears it on the document before the
// field does, so the menu and the list beside it have to let it go themselves.
export const keepEscapeForName = (event: globalThis.KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) event.preventDefault()
}

// Radix moves the focus to whatever item the mouse moves over or leaves, which would blur the field
// and save a half-typed name. A prevented pointer event makes Radix skip its handler; React builds
// its events from the native one, so preventing it on the document, before React, reaches them all.
function useHoldMenuWhileEditing(nameRef: RefObject<HTMLElement | null>) {
    useEffect(() => {
        const hold = (event: PointerEvent) => {
            const active = document.activeElement
            if (active instanceof HTMLInputElement && nameRef.current?.contains(active)) event.preventDefault()
        }
        document.addEventListener('pointermove', hold, true)
        document.addEventListener('pointerout', hold, true)
        return () => {
            document.removeEventListener('pointermove', hold, true)
            document.removeEventListener('pointerout', hold, true)
        }
    }, [nameRef])
}

export function WorkspaceMenuHeader({
    workspace,
    name,
    activeIcon,
    isMobile,
    switching,
    onToggleSwitching,
    listInPlace,
    workspacesSection,
    showCredit,
    credit,
    workspaceAdmin,
    manager,
}: {
    workspace: SessionWorkspace
    name: string
    activeIcon: string
    isMobile: boolean
    switching: boolean
    onToggleSwitching: () => void
    listInPlace: boolean
    workspacesSection: ReactNode
    showCredit: boolean
    credit: RerunCredit
    workspaceAdmin: boolean
    manager: WorkspaceManager | null
}) {
    const t = useTranslations('layout.workspaceMenu')
    const openBilling = useBillingStore(s => s.openBilling)
    const openWorkspacePanel = useWorkspaceSettingsStore(s => s.openWorkspacePanel)
    const errorText = useErrorText()
    const { refreshWorkspace } = useSession()
    const managed = manager !== null
    const trialing = workspace.subscription_status === 'trialing'
    const renamable = workspaceAdmin
    const nameRef = useRef<HTMLSpanElement>(null)
    useHoldMenuWhileEditing(nameRef)

    const rename = async (next: string) => {
        const formData = new FormData()
        formData.set('name', next)
        const result = await updateWorkspaceAction(formData)
        if (result.ok) await refreshWorkspace()
        else toast.error(errorText(result))
    }

    const identity = (
        <div className="flex min-w-0 flex-1 items-center gap-2.5 text-start">
            <WorkspaceLogoImage src={workspace.icon_url || activeIcon} fallbackSrc={activeIcon} className="size-8 shrink-0 rounded-full object-cover" />
            <div className="min-w-0">
                {renamable ? (
                    <span ref={nameRef} className="flex min-w-0" onPointerDown={keepFromMenu} onPointerUp={keepFromMenu} onPointerMove={keepFromMenu} onClick={keepFromMenu} onKeyDown={keepKeysFromMenu}>
                        <EditableName name={name} onRename={next => void rename(next)} label={t('rename')} maxLength={WORKSPACE_NAME_MAX} className="text-foreground" inputClassName="h-5 rounded px-1 py-0 text-sm md:text-sm" />
                    </span>
                ) : (
                    <div className="truncate text-sm font-medium text-foreground">{name}</div>
                )}
                <div className="truncate text-xs text-muted-foreground">{workspaceSummary(workspace, t)}</div>
            </div>
        </div>
    )

    // A list beside the menu has no room on a phone: there the header unfolds it in place instead.
    const identityTrigger = isMobile ? (
        <DropdownMenuItem
            aria-expanded={switching}
            onSelect={event => {
                event.preventDefault()
                onToggleSwitching()
            }}
            className={cn('p-1', switching && 'bg-accent')}
        >
            {identity}
            <ChevronsUpDownIcon className="size-4 text-muted-foreground" />
        </DropdownMenuItem>
    ) : (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger className="p-1 [&>svg:last-child]:text-muted-foreground">{identity}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-60 max-h-[calc(100dvh-5rem)] overflow-y-auto" onEscapeKeyDown={keepEscapeForName}>{workspacesSection}</DropdownMenuSubContent>
        </DropdownMenuSub>
    )

    return (
        <div className="flex flex-col gap-2.5 p-0.5">
            {identityTrigger}
            {!listInPlace && (
                <div className="flex flex-col gap-2.5 px-1 pb-1">
                    {showCredit && (
                        <CreditMeter
                            usedMicros={credit.usedMicros}
                            wholeMicros={credit.budgetMicros}
                            trial={trialing}
                            onOpen={() => (workspaceAdmin ? openBilling(undefined, 'workspace_menu') : undefined)}
                            manager={manager}
                            onAdd={workspaceAdmin && !managed ? () => openBilling(trialing ? undefined : 'credit_pack', 'workspace_menu') : undefined}
                        />
                    )}
                    <div className="flex gap-1.5">
                        {/* Open to every member: the dialog lands on the first page they may use. */}
                        <DropdownMenuItem onSelect={() => openWorkspacePanel('workspace')} className="h-7 flex-1 justify-center gap-1.5 rounded-md border border-border text-xs text-foreground">
                            <SettingsIcon className="size-3.5" />
                            {t('settings')}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openWorkspacePanel('members')} className="h-7 flex-1 justify-center gap-1.5 rounded-md border border-border text-xs text-foreground">
                            <UsersIcon className="size-3.5" />
                            {t('members')}
                        </DropdownMenuItem>
                    </div>
                </div>
            )}
        </div>
    )
}
