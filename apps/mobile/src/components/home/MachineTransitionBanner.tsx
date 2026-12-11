import type { MachineTransition, MachineTransitionView } from '@rerun/contracts'
import { View } from 'react-native'
import { useTranslations } from 'use-intl'

import { AppText } from '@/components/ui/AppText'
import { GlassStatus } from '@/components/ui/GlassStatus'
import { Icon } from '@/components/ui/Icon'
import type { IconName } from '@/components/ui/icon-names'
import { useTheme } from '@/theme/theme'
import { brand, radius, spacing } from '@/theme/tokens'

export const MACHINE_STATE_ICON: Record<MachineTransition, IconName> = {
    backup: 'database',
    updating: 'refresh-cw',
    restarting: 'rotate-cw',
    archived: 'archive',
    restoring: 'history',
}

// The web's card in the middle of the board, as a banner on the Home: what the machine is going
// through and when the coworkers come back, then a moment to say it is back.
export function MachineTransitionBanner({ transition }: { transition: MachineTransitionView | 'back' }) {
    const theme = useTheme()
    const t = useTranslations('mobileHome.machineState')
    const back = transition === 'back'
    const state = back ? 'back' : transition.kind
    const eta = back || transition.kind === 'archived' ? null : transition.minutesLeft === null ? t('etaUnknown') : transition.minutesLeft < 1 ? t('etaSoon') : t('eta', { minutes: Math.round(transition.minutesLeft) })
    const progress = back ? null : transition.progress

    return (
        <View style={{ gap: spacing.sm, marginHorizontal: spacing.lg, marginBottom: spacing.md, padding: spacing.lg, borderRadius: radius.lg, borderCurve: 'continuous', borderWidth: 1, borderColor: theme.border, backgroundColor: theme.card }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                {back ? <GlassStatus size="xs" /> : <Icon name={MACHINE_STATE_ICON[transition.kind]} size={16} color={theme.mutedForeground} />}
                <AppText variant="headline" style={{ flex: 1 }}>
                    {t(`${state}.title`)}
                </AppText>
            </View>
            <AppText variant="callout" tone="muted">
                {t(`${state}.description`)}
            </AppText>
            {eta && (
                <View style={{ gap: spacing.xs }}>
                    {progress !== null && (
                        <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.muted, overflow: 'hidden' }}>
                            <View style={{ width: `${Math.round(progress * 100)}%`, height: 4, borderRadius: 2, backgroundColor: brand.base }} />
                        </View>
                    )}
                    <AppText variant="footnote" tone="muted">
                        {eta}
                    </AppText>
                </View>
            )}
        </View>
    )
}
