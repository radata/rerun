import { PEAK_COUNT } from '@rerun/contracts'
import { formatPlaybackClock } from '@rerun/i18n/format'
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useTranslations } from 'use-intl'

import { AppText } from '@/components/ui/AppText'
import { Icon } from '@/components/ui/Icon'
import { useTheme } from '@/theme/theme'
import { fonts, spacing } from '@/theme/tokens'

import { VoiceWaveform } from '../VoiceWaveform'
import { useAudioFilePlayback } from './useAudioFilePlayback'

const BUTTON = 40
// React Native has no decoder to draw a file's shape from: the bars stay even and carry the progress.
const RESTING_PEAKS = Array.from({ length: PEAK_COUNT }, () => 0.25)

/** The web's in-message player for an audio file a coworker made: play, the name, the clock, the bars to seek on. */
export function AudioFileRow({ name, url, divided }: { name: string; url: string; divided: boolean }) {
    const t = useTranslations('mobileCards.file')
    const theme = useTheme()
    const playback = useAudioFilePlayback(url)
    const [waveWidth, setWaveWidth] = useState(0)
    const { playable, playing, durationMs, progress, toggle, seekAt } = playback

    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderTopWidth: divided ? 1 : 0, borderTopColor: theme.border }}>
            <Pressable onPress={toggle} disabled={!playable} accessibilityRole="button" accessibilityLabel={playing ? t('pause', { name }) : t('play', { name })} accessibilityState={{ disabled: !playable }} hitSlop={4} style={({ pressed }) => ({ width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.muted, opacity: !playable ? 0.5 : pressed ? 0.7 : 1 })}>
                <Icon name={playing ? 'pause-fill' : 'play-fill'} size={14} color={theme.foreground} />
            </Pressable>
            <View style={{ flex: 1, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm }}>
                    <AppText variant="callout" medium numberOfLines={1} style={{ flex: 1 }}>
                        {name}
                    </AppText>
                    <AppText variant="caption" tone="muted" style={{ fontFamily: fonts.mono, fontVariant: ['tabular-nums'] }}>
                        {formatPlaybackClock(playback)}
                    </AppText>
                </View>
                <Pressable onLayout={event => setWaveWidth(event.nativeEvent.layout.width)} onPress={event => waveWidth > 0 && seekAt(event.nativeEvent.locationX / waveWidth)} disabled={durationMs <= 0} accessibilityRole="adjustable" accessibilityLabel={t('seek', { name })}>
                    {/* The bars let the touch through, so `locationX` reads across the whole waveform rather than one bar. */}
                    <View pointerEvents="none" style={{ height: 24 }}>
                        {waveWidth > 0 && <VoiceWaveform peaks={RESTING_PEAKS} progress={progress} color={theme.foreground} width={waveWidth} height={24} />}
                    </View>
                </Pressable>
            </View>
        </View>
    )
}
