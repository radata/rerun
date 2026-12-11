import { FOREMAN_AGENT_ID } from '@rerun/contracts'
import { Pressable, View } from 'react-native'
import { useTranslations } from 'use-intl'

import { AVATAR, HOME_GUTTER, PinSwipe, ROW_LINE, ROW_LINE_GAP, ROW_PADDING, ROW_TITLE, type PinControl } from '@/components/home/CoworkerRow'
import type { ForemanLast } from '@/components/home/useForemanLast'
import { AppText } from '@/components/ui/AppText'
import { CoworkerAvatar } from '@/components/ui/CoworkerAvatar'
import { useMachineAway } from '@/data/machine-transition'
import { foremanLabel, useForemanName } from '@/data/useForemanName'
import { useTheme } from '@/theme/theme'
import { spacing } from '@/theme/tokens'

// The Foreman at the head of the list, drawn as a coworker's row: no time, its last conversation under its name.
export function ForemanRow({ last, selected = false, onPress, pin }: { last: ForemanLast; selected?: boolean; onPress: () => void; pin?: PinControl }) {
    const theme = useTheme()
    const t = useTranslations('mobileHome')
    // The Chief of Staff runs on the same machine: while it is away, it sleeps like the coworkers.
    const machineAway = useMachineAway()
    const line = machineAway ? t(`machineState.tile.${machineAway}`) : last.title || t('foreman.askAnything')
    const name = foremanLabel(useForemanName())
    const row = (
        <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={t('row.label', { name, line })} accessibilityHint={t('row.opensConversation')} accessibilityState={{ selected }} accessibilityActions={pin ? [{ name: 'togglePin', label: pin.pinned ? t('row.unpin') : t('row.pinToTop') }] : undefined} onAccessibilityAction={event => event.nativeEvent.actionName === 'togglePin' && pin?.onToggle()} style={selected ? { backgroundColor: theme.muted } : pin ? { backgroundColor: theme.background } : undefined}>
            {({ pressed }) => (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.lg, paddingVertical: ROW_PADDING, paddingHorizontal: HOME_GUTTER, opacity: pressed ? 0.6 : 1 }}>
                    <CoworkerAvatar coworker={{ id: FOREMAN_AGENT_ID, kind: 'foreman', status: last.running ? 'working' : 'idle' }} size={AVATAR} facing="right" />
                    <View style={{ flex: 1, gap: ROW_LINE_GAP }}>
                        <AppText variant="headline" numberOfLines={1} maxFontSizeMultiplier={1.4} style={ROW_TITLE}>
                            {name}
                        </AppText>
                        <AppText variant="callout" tone="muted" numberOfLines={1} maxFontSizeMultiplier={1.4} style={ROW_LINE}>
                            {line}
                        </AppText>
                    </View>
                </View>
            )}
        </Pressable>
    )
    return pin ? <PinSwipe pin={pin}>{row}</PinSwipe> : row
}
