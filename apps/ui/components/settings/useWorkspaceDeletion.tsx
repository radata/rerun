'use client'

import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { deleteWorkspaceAction, getWorkspaceDeletionStatusAction } from '@/app/api/_actions/workspace.actions'
import type { WorkspaceDeletionStatus } from '@/app/api/_services/workspace-deletion.service'
import { DeleteWorkspaceDialog } from '@/components/dialogs/DeleteWorkspaceDialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { useErrorText } from '@/hooks/useErrorText'
import { MessageSquareIcon, TriangleAlertIcon, UserRoundIcon, Users } from '@/lib/icons'
import { DEFAULT_WORKSPACE_NAME } from '@/lib/naming/workspace-name'
import { abortWorkspaceSwitch, beginWorkspaceSwitch, enterActiveWorkspace } from '@/lib/workspace/workspace-switch'

const CONSEQUENCES = [
    { icon: MessageSquareIcon, key: 'erased' },
    { icon: Users, key: 'members' },
    { icon: UserRoundIcon, key: 'stays' },
] as const

// Deleting the open workspace, wherever it is offered (its settings, the onboarding's workspace menu):
// whether it can go, the confirmation, then the tab follows to another workspace of the person.
// `readOnMount: false` for a place that outlives the status (the onboarding's pill stays up while a
// trial starts under it): it calls `refresh` each time the deletion is offered.
export function useWorkspaceDeletion(workspaceName: string | null, { readOnMount = true }: { readOnMount?: boolean } = {}) {
    const t = useTranslations('workspace.settings.delete')
    const tDialog = useTranslations('dialogs.deleteWorkspace')
    const errorText = useErrorText()
    const [status, setStatus] = useState<WorkspaceDeletionStatus | null>(null)
    const [confirming, setConfirming] = useState(false)
    const [pending, setPending] = useState(false)
    const latestRead = useRef(0)
    const name = workspaceName || DEFAULT_WORKSPACE_NAME

    const refresh = useCallback(() => {
        const read = ++latestRead.current
        void getWorkspaceDeletionStatusAction().then(result => {
            if (read === latestRead.current && result.ok) setStatus({ blocked: result.blocked, lifetime: result.lifetime })
        })
    }, [])

    useEffect(() => {
        if (readOnMount) refresh()
        return () => {
            latestRead.current += 1
        }
    }, [readOnMount, refresh])

    const blockedReason = status?.blocked ? t(`blocked.${status.blocked}`) : undefined

    const remove = async () => {
        setPending(true)
        beginWorkspaceSwitch({ loader: false })
        const result = await deleteWorkspaceAction({ confirmation: name }).catch(() => null)
        if (result?.ok) return enterActiveWorkspace()
        abortWorkspaceSwitch()
        setPending(false)
        setConfirming(false)
        toast.error(errorText(result ?? { code: 'deleteWorkspaceFailed' }))
    }

    const dialog = (
        <DeleteWorkspaceDialog open={confirming} onOpenChange={setConfirming} pending={pending} name={name} title={tDialog('title', { name })} description={tDialog('description')} confirmLabel={tDialog('confirm')} onConfirm={remove}>
            <ul className="flex flex-col gap-2">
                {CONSEQUENCES.map(consequence => (
                    <li key={consequence.key} className="flex items-start gap-2 text-sm">
                        <consequence.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        {tDialog(`consequences.${consequence.key}`)}
                    </li>
                ))}
            </ul>
            {status?.lifetime && (
                <Alert variant="warning">
                    <TriangleAlertIcon />
                    <AlertDescription>{tDialog('lifetime')}</AlertDescription>
                </Alert>
            )}
        </DeleteWorkspaceDialog>
    )

    return { status, blockedReason, refresh, ask: () => setConfirming(true), dialog }
}
