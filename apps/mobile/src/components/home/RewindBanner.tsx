import { bestEffort, type RewindYear } from '@rerun/contracts'
import * as SecureStore from 'expo-secure-store'
import { router, useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { Pressable, View } from 'react-native'
import { useTranslations } from 'use-intl'

import { fetchRewind } from '@/api/rewind'
import { useAuth } from '@/auth/AuthProvider'
import { AppText } from '@/components/ui/AppText'
import { Icon } from '@/components/ui/Icon'
import { keepRewind } from '@/rewind/latest'
import { useTheme } from '@/theme/theme'
import { radius, spacing } from '@/theme/tokens'

const dismissedKey = (workspaceId: number, year: number) => `rerun.rewind-dismissed.${workspaceId}.${year}`

function readDismissed(workspaceId: number, year: number): boolean {
    try {
        return SecureStore.getItem(dismissedKey(workspaceId, year)) === '1'
    } catch {
        return false
    }
}

// The web's Rewind corner card: while the year's story can be watched, the Home offers it until it is
// opened or put away.
export function RewindBanner() {
    const theme = useTheme()
    const t = useTranslations('mobileHome.rewind')
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const [read, setRead] = useState<{ workspaceId: number; year: RewindYear | null } | null>(null)
    const [hidden, setHidden] = useState<string | null>(null)

    useFocusEffect(
        useCallback(() => {
            if (!accessToken || !workspaceId) return
            bestEffort(
                fetchRewind({ accessToken, workspaceId }).then(view => {
                    keepRewind(workspaceId, view)
                    setRead({ workspaceId, year: view.year })
                }),
                'mobile.rewind.banner'
            )
        }, [accessToken, workspaceId])
    )

    const year = read && read.workspaceId === workspaceId ? read.year : null
    if (!year || !workspaceId) return null
    const key = dismissedKey(workspaceId, year.year)
    if (hidden === key || readDismissed(workspaceId, year.year)) return null
    const putAway = () => {
        bestEffort(SecureStore.setItemAsync(key, '1'), 'mobile.rewind.dismiss')
        setHidden(key)
    }
    const open = () => {
        putAway()
        router.push('/rewind')
    }

    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginHorizontal: spacing.lg, marginBottom: spacing.md, paddingVertical: spacing.md, paddingLeft: spacing.lg, borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: 1, borderColor: theme.border, backgroundColor: theme.card }}>
            <Pressable onPress={open} accessibilityRole="button" style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md, opacity: pressed ? 0.6 : 1 })}>
                <Icon name="history" size={16} color={theme.mutedForeground} />
                <View style={{ flex: 1, gap: spacing.xs }}>
                    <AppText variant="headline">{t('title', { year: year.year })}</AppText>
                    <AppText variant="callout" tone="muted">
                        {t('body')}
                    </AppText>
                </View>
            </Pressable>
            <Pressable onPress={putAway} accessibilityRole="button" accessibilityLabel={t('dismiss')} hitSlop={4} style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
                <Icon name="x" size={14} bold color={theme.mutedForeground} />
            </Pressable>
        </View>
    )
}
