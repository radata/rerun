import type { EngineTransition } from '@rerun/contracts'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { useTranslations } from 'use-intl'

import { MACHINE_STATE_ICON } from '@/components/home/MachineTransitionBanner'
import { AppText } from '@/components/ui/AppText'
import { GlassStatus } from '@/components/ui/GlassStatus'
import { Icon } from '@/components/ui/Icon'
import { useChatMachineNotice } from '@/data/machine-transition'
import { useTheme } from '@/theme/theme'
import { spacing } from '@/theme/tokens'

// What a chat's composer does with the machine: the notice over it, and whether sending waits for
// the engine to answer again.
export function useChatMachineGate(): { notice: ReactNode; sendBlocked: boolean } {
    const state = useChatMachineNotice()
    return { notice: state && <MachineComposerNotice state={state} />, sendBlocked: state !== null && state !== 'back' }
}

// Over the composer while the engine is away, so a message written meanwhile knows where it stands,
// then a moment to say the machine is back.
function MachineComposerNotice({ state }: { state: EngineTransition | 'back' }) {
    const theme = useTheme()
    const t = useTranslations('mobileHome.machineState')
    return (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.xs }}>
            {state === 'back' ? <GlassStatus size="xs" /> : <Icon name={MACHINE_STATE_ICON[state]} size={14} color={theme.mutedForeground} />}
            <AppText variant="footnote" tone="muted" numberOfLines={2} style={{ flex: 1 }}>
                <AppText variant="footnote" medium>
                    {t(`${state}.title`)}
                </AppText>
                {' · '}
                {state === 'back' ? t('back.description') : t('composer')}
            </AppText>
        </View>
    )
}
