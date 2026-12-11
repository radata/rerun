'use client'

import { ComputersDialog } from '@/components/computers/ComputersDialog'
import { AiProvidersDialog } from '@/components/dialogs/AiProvidersDialog'
import { CreateWorkspaceDialog } from '@/components/dialogs/CreateWorkspaceDialog'
import { KnowledgeBaseDialog } from '@/components/dialogs/KnowledgeBaseDialog'
import { ServersDialog } from '@/components/dialogs/ServersDialog'
import { WorkspacePowerDialog, type PowerAction } from '@/components/layout/WorkspacePowerControl'
import { SettingsDialogHost } from '@/components/settings/SettingsDialogHost'
import { VaultDialog } from '@/components/vault/VaultDialog'
import type { AppSlug } from '@/lib/apps/types'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { SERVERS_ENABLED } from '@rerun/cloud/servers'
import { PaidAppDialogs } from '@rerun/cloud/apps.client'
import type { WorkspaceFeatures } from '@rerun/contracts'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect } from 'react'

// Outside the menu: closing the menu would unmount a dialog it holds before it ever opens.
export function WorkspaceMenuDialogs({
    features,
    workspaceName,
    activeIcon,
    paidApps,
    createOpen,
    onCreateOpenChange,
    serversOpen,
    onServersOpenChange,
    powerAction,
    onPowerActionChange,
    onVaultClosed,
}: {
    features: WorkspaceFeatures
    workspaceName: string
    activeIcon: string
    paidApps: AppSlug[]
    createOpen: boolean
    onCreateOpenChange: (open: boolean) => void
    serversOpen: boolean
    onServersOpenChange: (open: boolean) => void
    powerAction: PowerAction | null
    onPowerActionChange: (action: PowerAction | null) => void
    onVaultClosed: () => void
}) {
    // Held in a store rather than in the menu: the foreman opens these panels too, from a chat that
    // does not own this menu.
    const panel = useWorkspaceSettingsStore(s => s.panel)
    const setPanel = useWorkspaceSettingsStore(s => s.setPanel)
    // The team invite email links straight to the members page, and the param is dropped at once so
    // a refresh does not reopen it.
    const searchParams = useSearchParams()
    const router = useRouter()
    const pathname = usePathname()
    const membersLinked = searchParams.get('members') === '1'
    useEffect(() => {
        if (!membersLinked) return
        setPanel('members')
        router.replace(pathname, { scroll: false })
    }, [membersLinked, setPanel, router, pathname])

    return (
        <>
            <SettingsDialogHost workspaceName={workspaceName} fallbackIconUrl={activeIcon} />
            <CreateWorkspaceDialog open={createOpen} onOpenChange={onCreateOpenChange} />
            {SERVERS_ENABLED && <ServersDialog open={serversOpen} onOpenChange={onServersOpenChange} />}
            {features.aiProviders && <AiProvidersDialog open={panel === 'ai_providers'} onOpenChange={open => setPanel(open ? 'ai_providers' : null)} />}
            {features.vault && (
                <VaultDialog
                    open={panel === 'vault'}
                    onOpenChange={open => {
                        setPanel(open ? 'vault' : null)
                        if (!open) onVaultClosed()
                    }}
                />
            )}
            <ComputersDialog open={panel === 'computers'} onOpenChange={open => setPanel(open ? 'computers' : null)} />
            {features.brain && <KnowledgeBaseDialog open={panel === 'knowledge_base'} onOpenChange={open => setPanel(open ? 'knowledge_base' : null)} />}
            <PaidAppDialogs apps={paidApps} />
            <WorkspacePowerDialog action={powerAction} onOpenChange={open => onPowerActionChange(open ? powerAction : null)} />
        </>
    )
}
