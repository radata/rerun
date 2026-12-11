import type { MachineHealthView, MachineSaturationRecap } from '@rerun/contracts'
import { formatDuration, formatNumber } from '@rerun/i18n/format'
import * as SecureStore from 'expo-secure-store'
import { useFocusEffect } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { useLocale, useTranslations } from 'use-intl'

import { fetchMachineSaturation } from '@/api/machine'
import { useAuth } from '@/auth/AuthProvider'
import { MachineTransitionBanner } from '@/components/home/MachineTransitionBanner'
import { AppText } from '@/components/ui/AppText'
import { Icon } from '@/components/ui/Icon'
import { useTheme } from '@/theme/theme'
import { radius, spacing, withAlpha } from '@/theme/tokens'
import { useMachineBack, useMachineHealthPoll, useMachineReadEvery, useMachineTransition } from '@/data/machine-transition'

// The machine reports its disk every minute, its memory every few seconds: a minute late is soon enough.
const REFRESH_MS = 60_000
// The last 24 hours move slowly: the Home comes back after every conversation, the reminder is read
// again only once this old, as on the web.
const RECAP_REFRESH_MS = 15 * 60_000

type Alert = NonNullable<MachineHealthView['alert']>

// One per workspace, holding the last saturated minute put away: a later saturation brings the reminder back.
const recapDismissedKey = (workspaceId: number) => `rerun.machine-recap-dismissed.${workspaceId}`

function readRecapDismissed(workspaceId: number): string | null {
    try {
        return SecureStore.getItem(recapDismissedKey(workspaceId))
    } catch {
        return null
    }
}

// The web's machine banner, without what the app cannot sell (App Store guideline 3.1.1): it says
// what fills the machine and what to do about it, never where to buy more.
export function MachineBanner() {
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const [alert, setAlert] = useState<Alert | null>(null)
    // Tied to the workspace they were read for: switching workspaces keeps the Home mounted.
    const [read, setRead] = useState<{ workspaceId: number; recap: MachineSaturationRecap | null } | null>(null)
    const [dismissedNow, setDismissedNow] = useState<{ workspaceId: number; at: string } | null>(null)
    const lastRecapRead = useRef<{ workspaceId: number; at: number } | null>(null)
    const transition = useMachineTransition()
    const back = useMachineBack()
    const onHealth = useCallback((view: MachineHealthView) => setAlert(view.alert), [])
    useMachineHealthPoll(useMachineReadEvery(REFRESH_MS), onHealth)

    useFocusEffect(
        useCallback(() => {
            if (!accessToken || !workspaceId) return
            const last = lastRecapRead.current
            if (!last || last.workspaceId !== workspaceId || Date.now() - last.at >= RECAP_REFRESH_MS) {
                lastRecapRead.current = { workspaceId, at: Date.now() }
                fetchMachineSaturation({ accessToken, workspaceId })
                    .then(view => setRead({ workspaceId, recap: view.recap }))
                    .catch(() => {})
            }
        }, [accessToken, workspaceId])
    )

    if (transition) return <MachineTransitionBanner transition={transition} />
    if (back) return <MachineTransitionBanner transition="back" />
    if (alert) return <MachineBannerView alert={alert} />
    const recap = read && read.workspaceId === workspaceId ? read.recap : null
    if (!recap || !workspaceId) return null
    const dismissed = dismissedNow?.workspaceId === workspaceId ? dismissedNow.at : readRecapDismissed(workspaceId)
    if (dismissed && dismissed >= recap.lastSaturatedAt) return null
    const dismiss = () => {
        SecureStore.setItemAsync(recapDismissedKey(workspaceId), recap.lastSaturatedAt).catch(() => {})
        setDismissedNow({ workspaceId, at: recap.lastSaturatedAt })
    }
    return <MachineRecapView recap={recap} onDismiss={dismiss} />
}

// The web's reminder of a machine saturated while nobody was looking, without the larger machine the
// app cannot sell (App Store guideline 3.1.1).
export function MachineRecapView({ recap, onDismiss }: { recap: MachineSaturationRecap; onDismiss: () => void }) {
    const theme = useTheme()
    const locale = useLocale()
    const t = useTranslations('mobileHome.machineRecap')
    const duration = formatDuration(recap.hours.reduce((sum, minutes) => sum + minutes, 0) * 60_000, locale)

    return (
        <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginHorizontal: spacing.lg, marginBottom: spacing.md, paddingVertical: spacing.md, paddingLeft: spacing.lg, borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: 1, borderColor: theme.border, backgroundColor: theme.card }}>
            <Icon name="server" size={16} color={theme.mutedForeground} />
            <View style={{ flex: 1, gap: spacing.xs }}>
                <AppText variant="headline">{t('title', { duration })}</AppText>
                <AppText variant="callout" tone="muted">
                    {t('details', { count: recap.failedTasks })}
                </AppText>
            </View>
            <Pressable onPress={onDismiss} accessibilityRole="button" accessibilityLabel={t('dismiss')} hitSlop={4} style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
                <Icon name="x" size={14} bold color={theme.mutedForeground} />
            </Pressable>
        </View>
    )
}

export function MachineBannerView({ alert }: { alert: Alert }) {
    const theme = useTheme()
    const locale = useLocale()
    const t = useTranslations('mobileHome.machine')
    const number = (value: number | null) => formatNumber(value ?? 0, locale, { maximumFractionDigits: 1 })
    const severe = alert.kind !== 'cpu' && !(alert.kind === 'disk' && alert.diskLevel === 'warn')
    // The palette has no warning color: a warning sits on a plain card, what stops the coworkers in red.
    const frame = severe ? { borderColor: withAlpha(theme.destructive, 0.35), backgroundColor: withAlpha(theme.destructive, theme.scheme === 'dark' ? 0.1 : 0.05) } : { borderColor: theme.border, backgroundColor: theme.card }
    const title = alert.kind === 'disk' ? (alert.diskLevel === 'full' ? t('diskFull.title') : t('diskFilling.title', { percent: formatNumber(Math.min(1, (alert.diskUsedGib ?? 0) / (alert.diskGib || 1)), locale, { style: 'percent', maximumFractionDigits: 0 }) })) : t(`${alert.kind}.title`)
    const body =
        alert.kind === 'disk'
            ? t('disk.body', { used: number(Math.ceil(alert.diskUsedGib ?? 0)), total: number(alert.diskGib) })
            : alert.kind === 'memory'
              ? t('memory.body', { limit: number(alert.memoryLimitGb) })
              : t(`${alert.kind}.body`)

    return (
        <View accessibilityRole="alert" style={{ gap: spacing.xs, marginHorizontal: spacing.lg, marginBottom: spacing.md, padding: spacing.lg, borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: 1, ...frame }}>
            <AppText variant="headline">{title}</AppText>
            <AppText variant="callout" tone="muted">
                {body}
            </AppText>
        </View>
    )
}
