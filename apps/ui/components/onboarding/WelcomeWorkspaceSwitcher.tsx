'use client'

import { PRICING_ICONS, switchableWorkspaces, WorkspaceSwitchItems } from '@/components/layout/WorkspaceSwitchItems'
import { useWorkspaceDeletion } from '@/components/settings/useWorkspaceDeletion'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { Trash2Icon } from '@/lib/icons'
import { useSession } from '@/supabase/session/SessionProvider'
import { WorkspacePill } from '@rerun/ui/chrome'
import { Skeleton } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'

// The board's workspace pill, over the onboarding of a new workspace: someone who created it by
// mistake goes back to the workspace they were in, or deletes it, instead of being held on its
// welcome steps (its settings are out of reach until it has a plan). Its row is decided on the
// server, so until the session has loaded the pill holds its place.
export function WelcomeWorkspaceSwitcher() {
    const t = useTranslations('layout.workspaceMenu')
    const tDelete = useTranslations('workspace.settings.delete')
    const { workspace, workspaces } = useSession()
    const deletion = useWorkspaceDeletion(workspace?.name ?? null, { readOnMount: false })
    if (!workspace || workspaces.length === 0) return <Skeleton className="h-(--chrome-size) w-40 rounded-full" />

    const sorted = switchableWorkspaces(workspaces)
    const activeIcon = PRICING_ICONS[Math.max(0, sorted.findIndex(w => w.id === workspace.id)) % PRICING_ICONS.length]

    return (
        <>
            <DropdownMenu onOpenChange={open => open && deletion.refresh()}>
                <DropdownMenuTrigger asChild>
                    <WorkspacePill className="max-w-full shrink" name={workspace.name || t('defaultName')} iconUrl={workspace.icon_url || activeIcon} fallbackIconUrl={activeIcon} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="bottom" className="w-60 max-h-[calc(100dvh-5rem)] overflow-y-auto">
                    <WorkspaceSwitchItems />
                    <DropdownMenuSeparator />
                    <TooltipDisabledReason reason={deletion.blockedReason} side="bottom" className="flex w-full">
                        <DropdownMenuItem variant="destructive" disabled={!deletion.status || !!deletion.status.blocked} onSelect={deletion.ask} className="w-full">
                            <Trash2Icon />
                            {tDelete('title')}
                        </DropdownMenuItem>
                    </TooltipDisabledReason>
                </DropdownMenuContent>
            </DropdownMenu>
            {deletion.dialog}
        </>
    )
}
