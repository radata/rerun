'use client'

import { useTranslations } from 'next-intl'
import type { PointerEvent } from 'react'

import { useAudioFilePlayback, useAudioPeaks } from '@/components/chat/useAudioFilePlayback'
import { VoiceWaveform } from '@/components/chat/VoiceWaveform'
import { downloadFromUrl } from '@/lib/files/raw-url'
import { DownloadIcon, PauseIcon, Play } from '@/lib/icons'
import { PEAK_COUNT } from '@/lib/voice/peaks'
import { formatPlaybackClock } from '@rerun/i18n/format'

export type ChatAudioTrack = { path: string; name: string; size: number; src: string | null }

const FLAT_PEAKS = Array.from({ length: PEAK_COUNT }, () => 0.25)
// Drawing the shape decodes the whole file in memory, and what it weighs there follows its length,
// not its size: 18 minutes is ~400 MB of samples, whatever the bitrate. A longer or heavier file, or
// one whose length is unknown, plays with even bars.
const MAX_WAVEFORM_BYTES = 10 * 1024 * 1024
const MAX_WAVEFORM_MS = 10 * 60 * 1000

function seekRatio(event: PointerEvent<HTMLElement>): number {
    const bounds = event.currentTarget.getBoundingClientRect()
    return (event.clientX - bounds.left) / bounds.width
}

function TrackDownloadButton({ src, name }: { src: string | null; name: string }) {
    const t = useTranslations('chat.audio')
    if (!src) return null
    return (
        <button
            type="button"
            onClick={() => downloadFromUrl(src, name)}
            aria-label={t('download', { name })}
            className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
        >
            <DownloadIcon className="size-3.5" />
        </button>
    )
}

/** The voice message's language for a file a coworker made: the waveform of the file doubles as its progress bar. */
function AudioTrack({ track }: { track: ChatAudioTrack }) {
    const t = useTranslations('chat.audio')
    const playback = useAudioFilePlayback(track.src)
    const drawable = track.size <= MAX_WAVEFORM_BYTES && playback.durationMs > 0 && playback.durationMs <= MAX_WAVEFORM_MS
    const peaks = useAudioPeaks(track.src, playback.played && drawable)
    const { status, playing, toggle } = playback

    return (
        <div className="flex w-full max-w-sm items-center gap-3 rounded-2xl border border-border bg-card p-2.5 pe-2">
            <button
                type="button"
                onClick={toggle}
                disabled={status === 'error'}
                aria-label={playing ? t('pause', { name: track.name }) : t('play', { name: track.name })}
                className="grid size-10 shrink-0 place-items-center rounded-full bg-foreground/10 text-foreground transition-colors hover:bg-foreground/20 disabled:opacity-50"
            >
                {playing ? <PauseIcon className="size-4" /> : <Play className="size-4 translate-x-px [&_*]:fill-current" />}
            </button>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium text-foreground" title={track.name}>
                        {track.name}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatPlaybackClock(playback)}</span>
                </div>
                <button
                    type="button"
                    disabled={playback.durationMs <= 0}
                    onPointerDown={event => playback.seekAt(seekRatio(event))}
                    aria-label={t('seek', { name: track.name })}
                    className="flex w-full cursor-pointer items-center text-foreground disabled:cursor-default"
                >
                    <VoiceWaveform peaks={peaks ?? FLAT_PEAKS} progress={playback.progress} height={24} />
                </button>
            </div>
            <TrackDownloadButton src={track.src} name={track.name} />
            <audio {...playback.audioProps} />
        </div>
    )
}

/** The audio files of a coworker's card, played inside the message instead of a viewer. */
export function ChatAudioFiles({ tracks }: { tracks: readonly ChatAudioTrack[] }) {
    if (tracks.length === 0) return null
    return (
        <div className="flex w-full flex-col gap-1.5">
            {tracks.map((track, index) => (
                <AudioTrack key={`${index}:${track.src ?? track.path}`} track={track} />
            ))}
        </div>
    )
}
