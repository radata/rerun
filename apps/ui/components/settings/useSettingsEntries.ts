'use client'

import { useBrand } from '@/components/brand/BrandProvider'
import { useWorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { useNeedsPlanToConnect } from '@/components/connections/NoPlanNotice'
import type { SettingsEntry } from '@/components/settings/SettingsDialog'
import { useWorkspaceFeatures } from '@/components/workspace/workspace-features'
import { AlertTriangle, BarChart3Icon, BellIcon, CreditCardIcon, KeyIcon, MailIcon, ScrollTextIcon, Settings2Icon, ShieldCheck, SunMoonIcon, UserRoundIcon, UsersIcon, WebhookIcon } from '@/lib/icons'
import type { SettingsPage } from '@/lib/settings/panels'
import { useBillingStore } from '@/stores/billing.store'
import { useIsWorkspaceAdmin, useSession } from '@/supabase/session/SessionProvider'
import { BILLING_ENABLED, isWorkspaceApiEntitled } from '@rerun/cloud/billing'
import { isWhiteLabel } from '@rerun/contracts'
import { useTranslations } from 'next-intl'

type Entry = SettingsEntry & { id: SettingsPage; children?: Entry[] }

type EntryText = 'general' | 'members' | 'billing' | 'usage' | 'developers' | 'auditLog' | 'profile' | 'security' | 'notifications' | 'emails' | 'preferences'

type SubEntryText = 'apiKeys' | 'webhooks' | 'coworkerNotifications' | 'alerts'

// The entries follow what the workspace menu used to offer, under the same conditions: an entry the
// workspace cannot have is left out, one the person may not use is shown greyed with its reason.
// Brain, the Vault, the AI providers and the Computers stay in the workspace menu: they are what the
// coworkers work with, not settings.
export function useSettingsEntries(): Entry[] {
    const t = useTranslations('layout.settings.entries')
    const menu = useTranslations('layout.workspaceMenu')
    const tManaged = useTranslations('managed.paused')
    const { workspace } = useSession()
    const workspaceAdmin = useIsWorkspaceAdmin()
    const features = useWorkspaceFeatures()
    const manager = useWorkspaceManager()
    const needsPlan = useNeedsPlanToConnect()
    const openBilling = useBillingStore(s => s.openBilling)
    const whiteLabel = isWhiteLabel(useBrand())

    const noWorkspace = !workspace
    const managed = manager !== null
    const apiEntitled = workspace ? isWorkspaceApiEntitled(workspace) : false
    const needsPlanReason = manager ? tManaged('reason', { manager: manager.name }) : menu('needsPlan')
    const adminOnly = (key: 'settings' | 'billing' | 'apiKeys' | 'auditLog') => (workspaceAdmin ? undefined : menu(`adminOnly.${key}`))

    const entry = (id: SettingsPage, scope: SettingsEntry['scope'], icon: SettingsEntry['icon'], key: EntryText, extra?: Pick<Entry, 'disabledReason' | 'action' | 'children'>): Entry => ({ id, scope, icon, label: t(`${key}.label`), description: t(`${key}.description`), ...extra })
    const sub = (id: SettingsPage, icon: SettingsEntry['icon'], key: SubEntryText): Entry => ({ id, scope: 'workspace', icon, label: t(`${key}.label`), title: t(`${key}.title`), description: t(`${key}.description`) })

    // A managed workspace pays its organization, on the page the organization names.
    const billingUrl = features.billing ? manager?.billingUrl : undefined
    const billingAction = billingUrl ? () => window.open(billingUrl, '_blank', 'noopener,noreferrer') : BILLING_ENABLED && !managed && !noWorkspace ? () => openBilling() : null

    const workspaceEntries: (Entry | false)[] = [
        !noWorkspace && entry('general', 'workspace', Settings2Icon, 'general', { disabledReason: adminOnly('settings') }),
        !noWorkspace && entry('members', 'workspace', UsersIcon, 'members'),
        !!billingAction && entry('billing', 'workspace', CreditCardIcon, 'billing', { disabledReason: adminOnly('billing'), action: billingAction }),
        features.usage && entry('usage', 'workspace', BarChart3Icon, 'usage', { disabledReason: needsPlan ? needsPlanReason : undefined }),
        // A workspace without API access is offered the plan that has it, from the same entry.
        (features.apiKeys || features.webhooks) &&
            entry('developers', 'workspace', KeyIcon, 'developers', {
                disabledReason: adminOnly('apiKeys') ?? (managed && !apiEntitled ? needsPlanReason : undefined),
                action: apiEntitled ? undefined : () => openBilling(undefined, features.apiKeys ? 'api_keys' : 'webhooks'),
                children: [features.apiKeys && sub('api_keys', KeyIcon, 'apiKeys'), features.webhooks && sub('webhooks', WebhookIcon, 'webhooks')].filter(item => item !== false),
            }),
        features.auditLog && entry('audit_log', 'workspace', ScrollTextIcon, 'auditLog', { disabledReason: adminOnly('auditLog') ?? (needsPlan ? needsPlanReason : undefined) }),
        entry('notifications', 'workspace', BellIcon, 'notifications', { children: [sub('coworker_notifications', BellIcon, 'coworkerNotifications'), sub('alerts', AlertTriangle, 'alerts')] }),
    ]

    const accountEntries: (Entry | false)[] = [
        entry('profile', 'account', UserRoundIcon, 'profile'),
        entry('security', 'account', ShieldCheck, 'security'),
        // The emails of the account are the same in every workspace, unlike the notifications. An
        // organization's clients get neither Rerun's news nor its billing notices.
        !whiteLabel && entry('emails', 'account', MailIcon, 'emails'),
        entry('preferences', 'account', SunMoonIcon, 'preferences'),
    ]

    return [...workspaceEntries, ...accountEntries].filter(item => item !== false)
}
