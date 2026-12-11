'use client'

import { useEffect, type RefObject } from 'react'

const CHAT_MEDIA_PLAY_EVENT = 'chat-media-play'

/** Tells every other video or audio file of the chat to pause, before `media` starts. */
export function announceChatMediaPlay(media: HTMLMediaElement) {
    window.dispatchEvent(new CustomEvent(CHAT_MEDIA_PLAY_EVENT, { detail: media }))
}

export function usePauseWhenOtherChatMediaPlays(mediaRef: RefObject<HTMLMediaElement | null>) {
    useEffect(() => {
        const pauseIfOther = (event: Event) => {
            if ((event as CustomEvent<HTMLMediaElement>).detail !== mediaRef.current) mediaRef.current?.pause()
        }
        window.addEventListener(CHAT_MEDIA_PLAY_EVENT, pauseIfOther)
        return () => window.removeEventListener(CHAT_MEDIA_PLAY_EVENT, pauseIfOther)
    }, [mediaRef])
}
