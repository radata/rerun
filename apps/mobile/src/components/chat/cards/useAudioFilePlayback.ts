import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus, type AudioPlayer, type AudioSource } from 'expo-audio'
import { useEffect, useRef, useState } from 'react'

import { fileHeadersFor } from '@/api/files'

import { useCaller } from './CardParts'

export type AudioFilePlayback = {
    playable: boolean
    playing: boolean
    started: boolean
    elapsedMs: number
    durationMs: number
    /** 0 to 1 through the file. */
    progress: number
    toggle: () => void
    seekAt: (ratio: number) => void
}

type Caller = NonNullable<ReturnType<typeof useCaller>>
type SignedSource = { token: string; source: AudioSource }

// One file plays at a time across the chat, the way the web pauses the others.
let playingNow: AudioPlayer | null = null

const signedSource = (caller: Caller, url: string): SignedSource => ({ token: caller.accessToken, source: { uri: url, headers: fileHeadersFor(caller, url) } })

/**
 * Plays a file a coworker made, streamed from the hub with the person's headers: the files route
 * answers byte ranges, so the player reads the length and seeks without pulling the whole file.
 */
export function useAudioFilePlayback(url: string): AudioFilePlayback {
    const caller = useCaller()
    // The player is keyed on its source, so the token stays out of it once set: a refresh (about once
    // an hour) would otherwise build a new player and lose the place. The next play swaps the headers.
    const [first, setFirst] = useState<SignedSource | null>(() => (caller ? signedSource(caller, url) : null))
    if (caller && !first) setFirst(signedSource(caller, url))
    const swappedToken = useRef<string | null>(null)
    const player = useAudioPlayer(first?.source ?? null, { updateInterval: 100 })
    const status = useAudioPlayerStatus(player)

    useEffect(() => {
        if (!status.didJustFinish) return
        player.pause()
        void player.seekTo(0)
    }, [status.didJustFinish, player])

    useEffect(
        () => () => {
            if (playingNow === player) playingNow = null
        },
        [player]
    )

    const durationMs = status.isLoaded && Number.isFinite(status.duration) ? status.duration * 1000 : 0
    const elapsedMs = status.currentTime * 1000

    const toggle = async () => {
        if (status.playing) return player.pause()
        if (playingNow && playingNow !== player) playingNow.pause()
        playingNow = player
        if (caller && first && caller.accessToken !== (swappedToken.current ?? first.token)) {
            const at = status.currentTime
            const fresh = signedSource(caller, url)
            player.replace(fresh.source)
            swappedToken.current = fresh.token
            if (at > 0) await player.seekTo(at)
        }
        await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false })
        player.play()
    }

    const seekAt = (ratio: number) => {
        if (durationMs <= 0) return
        void player.seekTo((Math.min(1, Math.max(0, ratio)) * durationMs) / 1000)
    }

    return {
        playable: Boolean(caller),
        playing: status.playing,
        started: status.playing || elapsedMs > 0,
        elapsedMs,
        durationMs,
        progress: durationMs > 0 ? Math.min(1, elapsedMs / durationMs) : 0,
        toggle: () => void toggle(),
        seekAt,
    }
}
