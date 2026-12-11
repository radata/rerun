import * as WebBrowser from 'expo-web-browser'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTranslations } from 'use-intl'

import { FORM_COLUMN_MAX_WIDTH } from '@/components/layout/split'
import { ForemanOrb } from '@/components/orb/ForemanOrb'
import { AppText } from '@/components/ui/AppText'
import { Button } from '@/components/ui/Button'
import { useLegalUrl, useUnderBrand } from '@/data/useBrand'
import { spacing } from '@/theme/tokens'

// Asked before anything the person types or shares leaves for an AI provider (App Store guideline
// 5.1.2(i)): the website of the onboarding is the first, then every message, photo and voice note.
export function AiConsent({ onAgree, onDecline }: { onAgree: () => Promise<void>; onDecline: () => void }) {
    const insets = useSafeAreaInsets()
    const [agreeing, setAgreeing] = useState(false)
    const t = useTranslations('mobileAuth')
    const privacyUrl = useLegalUrl('privacy')
    // Rerun's orb, which an organization's workspace never shows.
    const underBrand = useUnderBrand()

    const agree = async () => {
        setAgreeing(true)
        await onAgree().finally(() => setAgreeing(false))
    }

    return (
        <View style={{ flex: 1, width: '100%', maxWidth: FORM_COLUMN_MAX_WIDTH, alignSelf: 'center' }}>
            <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingHorizontal: spacing.xl, paddingVertical: spacing.xl, gap: spacing.lg }}>
                {!underBrand && <ForemanOrb size={48} />}
                <View style={{ gap: spacing.sm }}>
                    <AppText variant="title">{t('consent.title')}</AppText>
                    <AppText variant="callout" tone="muted">
                        {t('consent.body')}
                    </AppText>
                    <AppText variant="callout" tone="muted">
                        {t('consent.noTraining')}
                        {privacyUrl && (
                            <>
                                {' '}
                                <AppText variant="callout" style={{ textDecorationLine: 'underline' }} onPress={() => WebBrowser.openBrowserAsync(privacyUrl)} accessibilityRole="link">
                                    {t('consent.privacy')}
                                </AppText>
                            </>
                        )}
                    </AppText>
                </View>
            </ScrollView>

            <View style={{ flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.xl, paddingBottom: insets.bottom + spacing.md }}>
                <Button label={t('consent.notNow')} variant="ghost" size="lg" onPress={onDecline} disabled={agreeing} />
                <View style={{ flex: 1 }}>
                    <Button label={t('consent.agree')} size="lg" onPress={() => void agree()} loading={agreeing} />
                </View>
            </View>
        </View>
    )
}
