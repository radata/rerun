'use client'

import type { ComponentProps, RefObject } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { announceChatMediaPlay, usePauseWhenOtherChatMediaPlays } from '@/components/chat/chat-media-play'
import { PEAK_COUNT } from '@/lib/voice/peaks'

export type AudioFilePlayback = {
    status: 'loading' | 'ready' | 'error'
    playing: boolean
    started: boolean
    /** Played at least once: unlike `started`, it stays true once the file has ended. */
    played: boolean
    elapsedMs: number
    durationMs: number
    /** 0 to 1 through the file. */
    progress: number
    toggle: () => void
    seekAt: (ratio: number) => void
    audioProps: ComponentProps<'audio'> & { ref: RefObject<HTMLAudioElement | null> }
}

/**
 * Plays a file a coworker made, straight from its raw URL: the files route answers byte ranges, so
 * the browser reads the length from the header and seeks without pulling the whole file. Starting
 * one pauses any other playing in the chat. The state belongs to one `src`: key the component on it.
 */
export function useAudioFilePlayback(src: string | null): AudioFilePlayback {
    const audioRef = useRef<HTMLAudioElement | null>(null)
    const [status, setStatus] = useState<AudioFilePlayback['status']>(src ? 'loading' : 'error')
    const [playing, setPlaying] = useState(false)
    const [started, setStarted] = useState(false)
    const [played, setPlayed] = useState(false)
    const [elapsedMs, setElapsedMs] = useState(0)
    const [durationMs, setDurationMs] = useState(0)

    usePauseWhenOtherChatMediaPlays(audioRef)

    const toggle = useCallback(async () => {
        const audio = audioRef.current
        if (!audio || !src) return
        if (!audio.paused) return audio.pause()
        announceChatMediaPlay(audio)
        // A pause before the sound starts (a double click, another file started) rejects with an
        // AbortError; a file that cannot load or decode reports through `onError`.
        await audio.play().catch(() => {})
    }, [src])

    const seekAt = useCallback(
        (ratio: number) => {
            const audio = audioRef.current
            if (!audio || durationMs <= 0) return
            const clamped = Math.min(1, Math.max(0, ratio))
            audio.currentTime = (clamped * durationMs) / 1000
            setElapsedMs(clamped * durationMs)
            setStarted(true)
        },
        [durationMs]
    )

    const readDuration = (audio: HTMLAudioElement) => {
        if (Number.isFinite(audio.duration)) setDurationMs(audio.duration * 1000)
    }

    return {
        status,
        playing,
        started,
        played,
        elapsedMs,
        durationMs,
        progress: durationMs > 0 ? Math.min(1, elapsedMs / durationMs) : 0,
        toggle: () => void toggle(),
        seekAt,
        audioProps: {
            ref: audioRef,
            src: src ?? undefined,
            preload: 'metadata',
            onLoadedMetadata: event => {
                readDuration(event.currentTarget)
                setStatus('ready')
            },
            onDurationChange: event => readDuration(event.currentTarget),
            onError: () => setStatus('error'),
            onPlay: () => {
                setPlaying(true)
                setStarted(true)
                setPlayed(true)
            },
            onPause: () => setPlaying(false),
            onEnded: () => {
                setPlaying(false)
                setStarted(false)
                setElapsedMs(0)
            },
            onTimeUpdate: event => setElapsedMs(event.currentTarget.currentTime * 1000),
            className: 'hidden',
        },
    }
}

/**
 * The waveform of a file, decoded once it is first played: a long conversation does not download
 * every track it holds just to draw them. Like the playback, it belongs to one `src`.
 */
export function useAudioPeaks(src: string | null, wanted: boolean): number[] | null {
    const [peaks, setPeaks] = useState<number[] | null>(null)

    useEffect(() => {
        if (!src || !wanted || peaks) return
        let cancelled = false
        const context = new AudioContext()
        fetch(src)
            .then(res => (res.ok ? res.arrayBuffer() : Promise.reject(new Error('Could not read this audio file'))))
            .then(bytes => context.decodeAudioData(bytes))
            .then(buffer => {
                if (!cancelled) setPeaks(peaksOf(buffer.getChannelData(0)))
            })
            // A file the browser cannot decode keeps its even bars: the <audio> element may still play it.
            .catch(() => {})
            .finally(() => void context.close())
        return () => {
            cancelled = true
        }
    }, [src, wanted, peaks])

    return peaks
}

function peaksOf(samples: Float32Array): number[] {
    const bucket = Math.max(1, Math.floor(samples.length / PEAK_COUNT))
    const raw = Array.from({ length: PEAK_COUNT }, (_, index) => {
        let max = 0
        for (let i = index * bucket; i < Math.min(samples.length, (index + 1) * bucket); i++) max = Math.max(max, Math.abs(samples[i]))
        return max
    })
    const loudest = Math.max(...raw, 0.0001)
    return raw.map(value => Math.sqrt(value / loudest))
}
