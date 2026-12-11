'use client'

import { getSharedTemplateAction, installTemplateAction } from '@/app/api/_actions/template.actions'
import { claimSpaceAction } from '@/app/api/_actions/space.actions'
import { useErrorText } from '@/hooks/useErrorText'
import { rebaseOffset, resolveTargetSpace } from '@/lib/onboarding/target-space'
import { reportInstall } from '@/lib/templates/install-feedback'
import { useTemplateImportFlow } from '@/lib/templates/useTemplateImportFlow'
import { useBoardStore } from '@/stores/board.store'
import { useOnboardingStore } from '@/stores/onboarding.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

// The template counterpart of useStartPendingAgent: claims a Space when the workspace has none,
// then unpacks the template's captured agents into it. Shared by the trial start and the
// post-payment return. Resolves to false when no template is parked; throws on failure after
// toasting, leaving the parked entry in place so the chain can be retried.
export function useStartPendingTemplate() {
    const { workspace } = useSession()
    const t = useTranslations('templates.installFeedback')
    const errorText = useErrorText()
    const setStartingFirstAgent = useBoardStore(s => s.setStartingFirstAgent)
    const selectAgentWhenReady = useBoardStore(s => s.selectAgentWhenReady)
    const { run: startImport } = useTemplateImportFlow({ onDone: () => {} })

    return async function startPendingTemplate(): Promise<boolean> {
        if (!workspace) return false
        const parked = useOnboardingStore.getState().pendingTemplate
        if (!parked) return false

        // Parked from a card: nothing has been placed yet, so resume the ladder instead of
        // installing. The plan has just been acquired, what remains is the placement, which the user
        // does on the board.
        if (parked.needsPlacement) {
            const template = await getSharedTemplateAction(parked.slug)
            if (!template) {
                toast.error(t('noLongerAvailable', { title: parked.title }))
                useOnboardingStore.getState().clearPendingTemplate()
                return false
            }

            useOnboardingStore.getState().clearPendingTemplate()
            startImport(template)
            return true
        }

        setStartingFirstAgent(true)
        try {
            // A Space may already be there by now: conversion into an account that has one, a
            // second tab, or a retry after a failed install. Reuse it rather than claiming another.
            const existing = await resolveTargetSpace(workspace.id)
            let spaceId = existing?.id
            let corner = existing ? { colStart: existing.col_start, rowStart: existing.row_start } : null
            if (!spaceId || !corner) {
                const claim = await claimSpaceAction({ workspaceId: workspace.id })
                if (!claim.ok) {
                    toast.error(t('prepareBoxFailed'), { description: errorText(claim) })
                    throw new Error(claim.error)
                }
                spaceId = claim.spaceId
                corner = { colStart: claim.colStart, rowStart: claim.rowStart }
                // The Space row lands through realtime, which turns the board's loading placeholder
                // off well before the archives are downloaded and unpacked. Without this the board
                // sits empty and silent for the whole import.
                toast.info(t('settingUp', { title: parked.title }), { description: t('settingUpHint') })
            }

            // The agents land where the user dropped them on the placeholder, rebased on the Space
            // that ended up hosting them.
            const positions = parked.offsets?.map(offset => rebaseOffset(offset, corner))
            const result = await installTemplateAction({ slug: parked.slug, spaceId, positions })
            if (!result.ok) {
                toast.error(t('setUpFailed', { title: parked.title }), { description: errorText(result) })
                throw new Error(result.error)
            }

            // Agents actually placed: the only moment the parked entry is cleaned.
            useOnboardingStore.getState().clearPendingTemplate()
            reportInstall(result, parked.title)
            if (result.agentIds[0]) selectAgentWhenReady(result.agentIds[0])
            return true
        } catch (e) {
            setStartingFirstAgent(false)
            throw e
        }
    }
}
