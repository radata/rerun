import { TRIAL_DAYS, formatAmount } from '@rerun/contracts'
import { formatDate } from '@rerun/i18n/format'
import type { useTranslations } from 'next-intl'
import type { AppsOverview } from '@/app/api/_services/apps.service'
import { appInfo } from '@/lib/apps/catalog'

// What the paid app screens say about a workspace's slots: their price, what is offered, why nothing
// new can be connected.

export type AppsTranslator = ReturnType<typeof useTranslations<'apps'>>

export function slotPriceLabel(t: AppsTranslator, overview: Pick<AppsOverview, 'slotPriceCents' | 'interval'>): string {
    return t(overview.interval === 'yearly' ? 'slotPrice.yearly' : 'slotPrice.monthly', { price: formatAmount(overview.slotPriceCents, 'usd') })
}

function shortDate(iso: string, locale: string) {
    return formatDate(iso, locale, { month: 'long', day: 'numeric' })
}

export function slotTotal(overview: AppsOverview): number {
    return Math.max(overview.stripeSlots + (overview.subscriberTrialEndsAt ? 1 : 0), overview.connections.length)
}

export function workspaceBlockedReason(t: AppsTranslator, overview: AppsOverview): string | undefined {
    if (!overview.subscribed) return overview.managed ? t('blocked.paused') : t('blocked.notSubscribed')
    if (overview.paused) return t('blocked.paused')
    return undefined
}

// A client workspace asks the organization that runs it for another slot, a Slack one for a coworker.
export function managedAskMore(t: AppsTranslator, overview: Pick<AppsOverview, 'slug'>, manager: string): string {
    return t(overview.slug === 'slack' ? 'managed.askMoreCoworker' : 'managed.askMore', { organization: manager })
}

// Why nothing new can be connected right now, if so.
export function blockedReason(t: AppsTranslator, overview: AppsOverview, manager: string): string | undefined {
    const workspaceBlocked = workspaceBlockedReason(t, overview)
    if (workspaceBlocked) return workspaceBlocked
    if (overview.managed && overview.allowance === 'buy_slot') return managedAskMore(t, overview, manager)
    if (overview.allowance === 'buy_slot' && overview.workspaceTrialing) return t(overview.lifetime ? 'blocked.lifetimeTrialSlot' : 'blocked.trialSlot', { provider: appInfo(overview.slug).providerLabel })
    return undefined
}

export function slotsDescription(t: AppsTranslator, overview: AppsOverview, locale: string, manager: string): string {
    if (overview.managed) return t('managed.slots', { organization: manager })
    if (overview.slotsEndAt) return t('slots.lifetimeEnding', { date: shortDate(overview.slotsEndAt, locale) })
    if (overview.lifetime) return overview.workspaceTrialing ? t('slots.lifetimeTrial', { price: slotPriceLabel(t, overview) }) : t('slots.lifetime', { price: slotPriceLabel(t, overview) })
    if (overview.subscriberTrialEndsAt) return t('slots.subscriberTrial', { date: shortDate(overview.subscriberTrialEndsAt, locale), price: slotPriceLabel(t, overview) })
    if (overview.workspaceTrialing && overview.stripeSlots > 0) return t('slots.workspaceTrial')
    return t('slots.paid', { price: slotPriceLabel(t, overview) })
}

export function offer(t: AppsTranslator, overview: AppsOverview, locale: string, manager: string): { headline: string; detail: string } {
    if (overview.managed) {
        return overview.allowance === 'buy_slot'
            ? { headline: t(overview.slug === 'slack' ? 'managed.fullCoworkers' : 'managed.full'), detail: managedAskMore(t, overview, manager) }
            : { headline: t('offer.freeSlot.headline'), detail: t('managed.given', { organization: manager }) }
    }
    const price = slotPriceLabel(t, overview)
    // A Slack Pro slot holds a coworker, not an account of someone's.
    const perCoworker = overview.slug === 'slack'
    const thenPrice = (plan: 'subscriberTrial' | 'workspaceTrial' | 'lifetimeTrial') => (perCoworker ? t(`offer.perCoworker.${plan}`, { price }) : t(`offer.${plan}.detail`, { price }))
    const slotPrice = perCoworker ? t('offer.perCoworker.buySlot', { price }) : t('offer.buySlot.headline', { price })
    if (overview.slotsCheckoutTrialDays > 0) return { headline: t('offer.subscriberTrial.headline', { days: overview.slotsCheckoutTrialDays }), detail: thenPrice('lifetimeTrial') }
    if (overview.lifetime && overview.allowance === 'buy_slot') return { headline: slotPrice, detail: t('offer.lifetimeSlot.detail') }
    if (overview.allowance === 'subscriber_trial') return { headline: t('offer.subscriberTrial.headline', { days: TRIAL_DAYS }), detail: thenPrice('subscriberTrial') }
    if (overview.allowance === 'workspace_trial_slot') return { headline: t('offer.workspaceTrial.headline'), detail: thenPrice('workspaceTrial') }
    if (overview.allowance === 'free_slot') return { headline: t('offer.freeSlot.headline'), detail: freeSlotDetail(t, overview, locale) }
    return { headline: slotPrice, detail: t('offer.buySlot.detail') }
}

function freeSlotDetail(t: AppsTranslator, overview: AppsOverview, locale: string): string {
    if (!overview.lifetime) return t('offer.freeSlot.detail')
    if (overview.slotsEndAt) return t('offer.freeSlot.detailLifetimeEnding', { date: shortDate(overview.slotsEndAt, locale) })
    return t('offer.freeSlot.detailLifetime')
}

export function freeSlotHint(t: AppsTranslator, overview: AppsOverview): string {
    if (overview.allowance === 'subscriber_trial') return t('accounts.freeSlotHint.subscriberTrial', { days: TRIAL_DAYS })
    if (overview.allowance === 'workspace_trial_slot') return t('accounts.freeSlotHint.workspaceTrial')
    if (overview.slug === 'slack') return t('accounts.freeSlotHint.slack')
    return t('accounts.freeSlotHint.default', { provider: appInfo(overview.slug).providerLabel })
}
