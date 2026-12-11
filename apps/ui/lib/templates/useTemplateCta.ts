'use client'

import { TRIAL_DAYS, formatAmount, trialLimitsCaption } from '@rerun/contracts'
import { useLocale, useTranslations } from 'next-intl'
import { useTransition } from 'react'
import { useWorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { isSubscriptionEntitled, PLAN_CURRENCY, basePriceCents, trialOffer, trialOfferLine } from '@rerun/cloud/billing'
import { startPlan } from '@rerun/cloud/billing.client'
import { CreditCard, LayoutGridIcon, type LucideIcon } from '@/lib/icons'
import { useBoardStore } from '@/stores/board.store'
import { useOnboardingStore } from '@/stores/onboarding.store'
import { useSession } from '@/supabase/session/SessionProvider'
import type { LibraryTemplate } from './library'
import { useTemplateImportFlow } from './useTemplateImportFlow'

// The door this click is about to go through. `blocked` = nothing to go through, the template
// cannot be installed. `installed` = its coworkers are already on the board: the click opens them
// instead of placing others.
export type TemplateGate = 'plan' | 'place' | 'installed' | 'blocked'

export type TemplateStep = { label: string; caption: string; icon: LucideIcon }

export type TemplateCta = {
    gate: TemplateGate
    label: string
    note: string | null
    // What the user will go through, in order, before their agents are on the board. Empty when a
    // single click is enough: there is nothing to announce.
    steps: TemplateStep[]
    disabled: boolean
    // Rendered as the button's title, so a disabled button still explains itself on hover.
    disabledReason: string | null
    pending: boolean
    run: () => void
    secondary?: { label: string; run: () => void }
}

// Installing a template means going through two doors in this order: having a plan, placing the
// agents. Every surface (a shared link's card, the library panel) asks the same question in the same
// place, and every return from Stripe re-enters the ladder rather than a parallel path. The button
// label always names the next door, and `steps` announces in advance those that remain behind it.
export function useTemplateCta(template: LibraryTemplate, onDone: () => void): TemplateCta {
    const { workspace } = useSession()
    const manager = useWorkspaceManager()
    const { run: startImport } = useTemplateImportFlow({ onDone })
    const [pending, startTransition] = useTransition()
    const installed = useBoardStore(s => s.agents.find(agent => agent.templateId === template.id) ?? null)
    const t = useTranslations('templates.cta')
    const tManaged = useTranslations('managed')
    const tTrial = useTranslations('billing.trialOffer')
    const locale = useLocale()

    const count = template.archiveAgentNames.length
    const planPrice = formatAmount(basePriceCents(), PLAN_CURRENCY, locale)
    const placeLabel = t('place', { count })

    // One free trial per workspace, with or without a card depending on the test arm. Here for the
    // label only: the server decides at the click.
    const offer = trialOffer(workspace)
    const trialEligible = offer !== 'paid'
    const trialTerms = trialOfferLine(offer, tTrial, locale)

    const trialStep: TemplateStep = trialEligible
        ? { label: tTrial('startTrial', { days: TRIAL_DAYS }), caption: trialLimitsCaption(tTrial), icon: CreditCard }
        : { label: tTrial('subscribe', { price: planPrice }), caption: tTrial('billedToday'), icon: CreditCard }
    const placeStep: TemplateStep = { label: placeLabel, caption: t('placeCaption', { count }), icon: LayoutGridIcon }

    const entitled = isSubscriptionEntitled(workspace?.subscription_status)

    // Door 1. Card-less trial, card Checkout or immediate billing: the server decides (startPlan).
    // The template is parked BEFORE: it is the only trace that survives the round trip, and it is
    // what PostPaymentDialog re-reads on return to resume the ladder where it stopped.
    const startTrial = () => {
        useOnboardingStore.getState().setPendingTemplate({ slug: template.slug, title: template.title, agentCount: count, needsPlacement: true })
        startTransition(() => startPlan('template_cta'))
    }

    // Door 2.
    const use = () => startImport(template)

    if (count === 0) {
        return { gate: 'blocked', label: t('useTemplate'), note: t('nothingCaptured'), steps: [], disabled: true, disabledReason: null, pending: false, run: () => {} }
    }

    // Coworkers already placed open first: a second team with the same names, each to install from
    // scratch, is only placed on an explicit "Install again".
    if (installed) {
        return {
            gate: 'installed',
            label: t('open', { name: installed.name }),
            note: t('alreadyOnBoard'),
            steps: [],
            disabled: false,
            disabledReason: null,
            pending: false,
            run: () => {
                useBoardStore.getState().openAgentChat(installed.id)
                onDone()
            },
            secondary: { label: t('installAgain'), run: () => startImport(template, { again: true }) },
        }
    }

    // What an organization runs is not sold a plan.
    if (manager && !entitled) {
        return { gate: 'blocked', label: t('useTemplate'), note: null, steps: [], disabled: true, disabledReason: tManaged('paused.reason', { manager: manager.name }), pending: false, run: () => {} }
    }

    if (!entitled) {
        return {
            gate: 'plan',
            label: trialEligible ? t('trialInstall') : t('planInstall', { plan: planPrice }),
            note: trialEligible ? trialTerms : tTrial('trialUsed'),
            steps: [trialStep, placeStep],
            disabled: false,
            disabledReason: null,
            pending,
            run: startTrial,
        }
    }

    return { gate: 'place', label: placeLabel, note: null, steps: [], disabled: false, disabledReason: null, pending, run: use }
}
