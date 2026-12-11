'use client'

import { isWhiteLabel } from '@rerun/contracts'
import { useBrand } from '@/components/brand/BrandProvider'
import { RERUN_CLOUD } from '@rerun/cloud/edition'
import { useWorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { useWorkspaceFeatures } from '@/components/workspace/workspace-features'
import { UpgradePill } from '@rerun/cloud/billing.client'
import { OrganizationMenuItem } from '@rerun/cloud/organizations.client'
import { usePaidAppsStore } from '@rerun/cloud/apps.client'
import { useEnabledPaidApps } from '@/components/layout/FeatureFlagsProvider'
import { HelpButton } from '@/components/layout/HelpButton'
import { WhatsNewMenuItem } from '@/components/layout/ToolbarActions'
import { RewindMenuItem } from '@/components/rewind/RewindEntry'
import type { PowerAction } from '@/components/layout/WorkspacePowerControl'
import { useVaultSignedOutCount } from '@/components/layout/workspace-menu/useVaultSignedOutCount'
import { WorkspaceMenuApps } from '@/components/layout/workspace-menu/WorkspaceMenuApps'
import { WorkspaceMenuBilling } from '@/components/layout/workspace-menu/WorkspaceMenuBilling'
import { WorkspaceMenuDeveloper } from '@/components/layout/workspace-menu/WorkspaceMenuDeveloper'
import { WorkspaceMenuDialogs } from '@/components/layout/workspace-menu/WorkspaceMenuDialogs'
import { WorkspaceMenuAccount } from '@/components/layout/workspace-menu/WorkspaceMenuAccount'
import { keepEscapeForName, WorkspaceMenuHeader } from '@/components/layout/workspace-menu/WorkspaceMenuHeader'
import { WorkspaceMenuMachine } from '@/components/layout/workspace-menu/WorkspaceMenuMachine'
import { WorkspaceMenuRoles } from '@/components/layout/workspace-menu/WorkspaceMenuRoles'
import { WorkspaceMenuWorkspaces } from '@/components/layout/workspace-menu/WorkspaceMenuWorkspaces'
import { WorkspaceLogoImage, WorkspacePill } from '@rerun/ui/chrome'
import { PRICING_ICONS, switchableWorkspaces } from '@/components/layout/WorkspaceSwitchItems'
import { useIsMobile } from '@rerun/ui/primitives'
import { useNeedsPlanToConnect } from '@/components/connections/NoPlanNotice'
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { BILLING_ENABLED, isLifetimePlan } from '@rerun/cloud/billing'
import { useBrainProposalCount } from '@/hooks/useBrainProposalCount'
import { useIsAdmin } from '@/hooks/useIsAdmin'
import { useRerunCredit } from '@/hooks/useRerunCredit'
import { useBrainStore } from '@/stores/brain.store'
import { useIsWorkspaceAdmin, useSession } from '@/supabase/session/SessionProvider'
import { ChevronDownIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { Fragment, useState } from 'react'
import { useTranslations } from 'next-intl'

// `column`: at the top of the Simple view's list, in the flow, alone: help and the offer sit at its foot.
export function WorkspaceSwitcher({ placement = 'corner' }: { placement?: 'corner' | 'column' }) {
    const whiteLabel = isWhiteLabel(useBrand())
    const manager = useWorkspaceManager()
    const managed = manager !== null
    const features = useWorkspaceFeatures()
    const tManaged = useTranslations('managed.paused')
    const t = useTranslations('layout.workspaceMenu')
    const { workspace, workspaces, signOut } = useSession()
    const paidApps = useEnabledPaidApps()
    const openApp = usePaidAppsStore(s => s.openApp)
    const isAdmin = useIsAdmin()
    const workspaceAdmin = useIsWorkspaceAdmin()
    const [serversOpen, setServersOpen] = useState(false)
    const [createOpen, setCreateOpen] = useState(false)
    // The confirmation cannot live inside the menu: closing the menu would unmount it before it
    // ever opens.
    const [powerAction, setPowerAction] = useState<PowerAction | null>(null)
    const refreshBrainProposals = useBrainStore(s => s.refreshProposalCount)
    const brainProposals = useBrainProposalCount(Boolean(workspace))
    // Brain, AI providers and the Vault all live on the workspace's machine, and a workspace gets one
    // only once it is on a plan.
    const needsPlan = useNeedsPlanToConnect()
    // Entries of the Vault waiting on a sign-in: the layout's count, read again each time the menu opens.
    const { vaultSignedOut, refreshVaultSignedOut } = useVaultSignedOutCount()
    const credit = useRerunCredit()
    const isMobile = useIsMobile()
    const [switching, setSwitching] = useState(false)

    if (!workspace) return null

    const needsPlanReason = manager ? tManaged('reason', { manager: manager.name }) : t('needsPlan')
    const sorted = switchableWorkspaces(workspaces)
    const activeIndex = Math.max(0, sorted.findIndex(w => w.id === workspace.id))
    const activeIcon = PRICING_ICONS[activeIndex % PRICING_ICONS.length]
    const name = workspace.name || t('defaultName')

    const listInPlace = isMobile && switching
    // Refer a friend lives in the plan dialog, which only a paying Stripe subscriber gets.
    const canRefer = !whiteLabel && !managed && BILLING_ENABLED && workspace.subscription_status === 'active' && !!workspace.stripe_customer_id && !isLifetimePlan(workspace)
    const showCredit = features.billing && !credit.none && (credit.budgetMicros > 0 || managed) && workspace.subscription_status !== 'past_due'

    const workspacesSection = <WorkspaceMenuWorkspaces managed={managed} onCreate={() => setCreateOpen(true)} />

    const headerSection = (
        <WorkspaceMenuHeader
            workspace={workspace}
            name={name}
            activeIcon={activeIcon}
            isMobile={isMobile}
            switching={switching}
            onToggleSwitching={() => setSwitching(value => !value)}
            listInPlace={listInPlace}
            workspacesSection={workspacesSection}
            showCredit={showCredit}
            credit={credit}
            workspaceAdmin={workspaceAdmin}
            manager={manager}
        />
    )

    const workspaceItemsSection = (
        <>
            <WorkspaceMenuMachine features={features} whiteLabel={whiteLabel} needsPlan={needsPlan} needsPlanReason={needsPlanReason} brainProposals={brainProposals} vaultSignedOut={vaultSignedOut} />
            <WorkspaceMenuDeveloper workspaceAdmin={workspaceAdmin} onOpenServers={() => setServersOpen(true)} />
            <WorkspaceMenuBilling workspaceAdmin={workspaceAdmin} canRefer={canRefer} />
            <WhatsNewMenuItem />
            <RewindMenuItem />
            <OrganizationMenuItem offer={!managed} />
            <WorkspaceMenuApps apps={paidApps} onOpen={slug => openApp(slug)} />
        </>
    )

    const showAdmin = RERUN_CLOUD && isAdmin
    const rolesSection = showAdmin && <WorkspaceMenuRoles showAdmin={showAdmin} onPickPower={setPowerAction} />

    const footerSection = <WorkspaceMenuAccount onSignOut={signOut} />

    // From the workspace and what runs on it to the person using it. The other workspaces hang off the header.
    const sections = (listInPlace ? [headerSection, workspacesSection] : [headerSection, workspaceItemsSection, rolesSection, footerSection]).filter(Boolean)

    return (
        // Leaves room for the view controls in the top-right corner: on a phone the workspace name
        // truncates rather than pushing the row under them.
        <div className={cn('flex items-center gap-2', placement === 'column' ? 'min-w-0' : 'absolute top-(--chrome-top) start-4 z-40 max-w-[calc(100%-2*var(--chrome-edge)-var(--chrome-size)-var(--chrome-gap))]')}>
            <DropdownMenu
                modal={false}
                onOpenChange={open => {
                    if (!open) return setSwitching(false)
                    void refreshBrainProposals()
                    refreshVaultSignedOut()
                }}
            >
                {placement === 'column' ? (
                    <DropdownMenuTrigger asChild>
                        <button type="button" className="relative flex h-8 max-w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent">
                            <span className="relative shrink-0">
                                <WorkspaceLogoImage src={workspace.icon_url || activeIcon} fallbackSrc={activeIcon} className="size-6 rounded-md object-cover" />
                                {brainProposals > 0 && <span className="pointer-events-none absolute -top-0.5 -end-0.5 size-2 rounded-full bg-destructive ring-2 ring-sidebar" />}
                            </span>
                            <span dir="auto" className="relative truncate">{name}</span>
                            <ChevronDownIcon className="relative size-3.5 shrink-0 text-muted-foreground" />
                        </button>
                    </DropdownMenuTrigger>
                ) : (
                    <div className="relative min-w-0">
                        <DropdownMenuTrigger asChild>
                            <WorkspacePill className="max-w-full shrink" name={name} iconUrl={workspace.icon_url || activeIcon} fallbackIconUrl={activeIcon} />
                        </DropdownMenuTrigger>
                        {brainProposals > 0 && <span className="pointer-events-none absolute top-0.5 end-0.5 size-2 rounded-full bg-destructive ring-2 ring-card" />}
                    </div>
                )}
                <DropdownMenuContent
                    align="start"
                    side="bottom"
                    className="w-64 max-h-[calc(100dvh-5rem)] overflow-y-auto"
                    onEscapeKeyDown={keepEscapeForName}
                >
                    {sections.map((section, index) => (
                        <Fragment key={index}>
                            {index > 0 && <DropdownMenuSeparator />}
                            {section}
                        </Fragment>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
            {/* The Simple view's list keeps them at its foot, out of the way of the workspace's name. */}
            {placement === 'corner' && (
                <>
                    <HelpButton />
                    <UpgradePill />
                </>
            )}

            <WorkspaceMenuDialogs
                features={features}
                workspaceName={name}
                activeIcon={activeIcon}
                paidApps={paidApps}
                createOpen={createOpen}
                onCreateOpenChange={setCreateOpen}
                serversOpen={serversOpen}
                onServersOpenChange={setServersOpen}
                powerAction={powerAction}
                onPowerActionChange={setPowerAction}
                onVaultClosed={refreshVaultSignedOut}
            />
        </div>
    )
}
