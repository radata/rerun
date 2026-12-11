// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { announceChatMediaPlay, usePauseWhenOtherChatMediaPlays } from './chat-media-play'

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    root = null
    container = null
})

function Audio() {
    const ref = useRef<HTMLAudioElement>(null)
    usePauseWhenOtherChatMediaPlays(ref)
    return <audio ref={ref} data-testid="audio" />
}

function Video() {
    const ref = useRef<HTMLVideoElement>(null)
    usePauseWhenOtherChatMediaPlays(ref)
    return <video ref={ref} data-testid="video" />
}

describe('one media plays at a time in the chat', () => {
    it('pauses a video when an audio file starts, and not the audio itself', async () => {
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () =>
            root!.render(
                <div>
                    <Audio />
                    <Video />
                </div>
            )
        )
        const audio = container.querySelector<HTMLMediaElement>('[data-testid="audio"]')!
        const video = container.querySelector<HTMLMediaElement>('[data-testid="video"]')!
        const audioPause = vi.spyOn(audio, 'pause').mockImplementation(() => {})
        const videoPause = vi.spyOn(video, 'pause').mockImplementation(() => {})
        announceChatMediaPlay(audio)
        expect(videoPause).toHaveBeenCalledOnce()
        expect(audioPause).not.toHaveBeenCalled()
    })
})
