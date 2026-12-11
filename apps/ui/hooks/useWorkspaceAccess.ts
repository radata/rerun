'use client'

import { ARCHIVE_RETENTION_DAYS } from '@/lib/archive/retention'
import { useWorkspaceManager, type WorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { isMachineEntitled } from '@rerun/cloud/billing'
import { useSession } from '@/supabase/session/SessionProvider'
import { useTranslations } from 'next-intl'

// `paused`: the plan ended and the machine was archived away; the board still draws every agent,
// locked. `restoring`: the workspace pays again and its archive is on its way back to a machine.
export type WorkspaceAccess = 'live' | 'paused' | 'restoring'

const DAY_MS = 86_400_000

type WorkspaceAccessState = {
    access: WorkspaceAccess
    keptUntil: Date | null
    needsMachineReason: string | null
    paymentFailed: boolean
    // Run by an organization, which is the one to bring it back.
    manager: WorkspaceManager | null
}

const LIVE: WorkspaceAccessState = { access: 'live', keptUntil: null, needsMachineReason: null, paymentFailed: false, manager: null }

// `needsMachineReason` is what a control that needs the machine says while it is disabled.
// `paymentFailed`: paused over a declined charge, with the subscription still there to be paid.
export function useWorkspaceAccess(): WorkspaceAccessState {
    const { workspace } = useSession()
    const archivedAt = workspace?.boxes_archived_at ?? null
    const t = useTranslations('workspace.access')
    const tManaged = useTranslations('managed.paused')
    const manager = useWorkspaceManager()
    if (!workspace) return LIVE

    // Put away by its organization, whatever its machine has come to: nothing expires, nothing is owed.
    if (manager) {
        if (!isMachineEntitled(workspace.subscription_status)) return { ...LIVE, access: 'paused', needsMachineReason: tManaged('reason', { manager: manager.name }), manager }
        return archivedAt ? { ...LIVE, access: 'restoring', needsMachineReason: t('restoring'), manager } : { ...LIVE, manager }
    }

    if (!archivedAt) return LIVE

    const access = isMachineEntitled(workspace.subscription_status) ? 'restoring' : 'paused'
    const paymentFailed = workspace.subscription_status === 'past_due'
    const keptUntil = new Date(new Date(archivedAt).getTime() + ARCHIVE_RETENTION_DAYS * DAY_MS)
    return { access, keptUntil, needsMachineReason: paymentFailed ? t('paymentFailed') : t(access), paymentFailed, manager: null }
}
