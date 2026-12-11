'use client'

import { useTranslations } from 'next-intl'

import { useWorkspaceDeletion } from '@/components/settings/useWorkspaceDeletion'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { PanelRow } from '@/components/ui/panel-row'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { Trash2Icon } from '@/lib/icons'
import { useBillingStore } from '@/stores/billing.store'

// The last row of Workspace settings: the workspace in hand goes, the account and the others stay.
export function DeleteWorkspaceField({ workspaceName, onOpenBilling }: { workspaceName: string | null; onOpenBilling: () => void }) {
    const t = useTranslations('workspace.settings.delete')
    const openBilling = useBillingStore(state => state.openBilling)
    const { status, blockedReason, ask, dialog } = useWorkspaceDeletion(workspaceName)

    const action =
        status?.blocked === 'renews' ? (
            <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                    onOpenBilling()
                    openBilling()
                }}
            >
                {t('openBilling')}
            </Button>
        ) : (
            <TooltipDisabledReason reason={blockedReason}>
                <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive" disabled={!status || !!status.blocked} onClick={ask}>
                    <span className="max-sm:hidden">{t('button')}</span>
                    <span className="sm:hidden">{t('buttonShort')}</span>
                </Button>
            </TooltipDisabledReason>
        )

    return (
        <>
            <div className="h-px bg-border" />
            <PanelRow leading={<Icon icon={Trash2Icon} size="sm" />} title={t('title')} description={blockedReason ?? t('description')} actions={action} />
            {dialog}
        </>
    )
}
