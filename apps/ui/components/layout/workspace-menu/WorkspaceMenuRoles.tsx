'use client'

import { WorkspacePowerMenuItems, type PowerAction } from '@/components/layout/WorkspacePowerControl'
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu'
import { GaugeIcon, ShieldCheckIcon } from '@/lib/icons'
import { ADMIN_URL } from '@rerun/cloud/admin'
import Link from 'next/link'
import { useTranslations } from 'next-intl'

// The admin panel and the machine controls belong to Rerun Cloud; a self-hosted install has neither.
function AdminSubmenu({ onPickPower }: { onPickPower: (action: PowerAction) => void }) {
    const t = useTranslations('layout.workspaceMenu')
    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2 text-muted-foreground">
                <ShieldCheckIcon className="size-4" />
                {t('admin')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-48">
                <DropdownMenuItem asChild className="gap-2 text-muted-foreground">
                    <Link href={`${ADMIN_URL}/admin`}>
                        <GaugeIcon className="size-4" />
                        {t('adminPanel')}
                    </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <WorkspacePowerMenuItems onPick={onPickPower} />
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    )
}

export function WorkspaceMenuRoles({ showAdmin, onPickPower }: { showAdmin: boolean; onPickPower: (action: PowerAction) => void }) {
    return showAdmin ? <AdminSubmenu onPickPower={onPickPower} /> : null
}
