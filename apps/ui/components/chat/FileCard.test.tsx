// @vitest-environment happy-dom
import type { FileCard as FileCardData } from '@rerun/contracts'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FileCard } from './FileCard'

vi.mock('@/components/chat/AttachmentLightbox', () => ({ AttachmentLightbox: ({ paths, index }: { paths: string[]; index: number }) => createElement('div', { 'data-testid': 'lightbox' }, `${index}:${paths.join(',')}`) }))

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
    act(() => root?.unmount())
    vi.restoreAllMocks()
    container?.remove()
    root = null
    container = null
})

const entry = (name: string) => ({ path: `out/${name}`, name, size: 1_000, scope: 'agent' as const })

async function show(card: FileCardData, agentId?: string) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(createElement(FileCard, { card, agentId })))
    return {
        audios: () => [...container!.querySelectorAll('audio')],
        button: (label: string) => container!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
        tile: (name: string) => container!.querySelector(`[title="${name}"]`),
    }
}

describe('FileCard with audio files', () => {
    it('plays an audio file in the message, read from the Box, and keeps a tile for the others', async () => {
        const { audios, button, tile } = await show({ kind: 'file', files: [entry('intro.mp3'), entry('script.pdf')] }, 'agent-1')
        expect(audios()).toHaveLength(1)
        expect(audios()[0].getAttribute('src')).toContain('/api/files/raw?agentId=agent-1&path=out%2Fintro.mp3')
        expect(button('Play intro.mp3')?.disabled).toBe(false)
        expect(button('Download intro.mp3')).not.toBeNull()
        expect(tile('script.pdf')).not.toBeNull()
    })

    it('gives every audio file of the card its own player', async () => {
        const { audios } = await show({ kind: 'file', files: [entry('a.mp3'), entry('b.wav'), entry('c.m4a')] }, 'agent-1')
        expect(audios()).toHaveLength(3)
    })

    it('opens the other files of the card in the lightbox, without the audio', async () => {
        await show({ kind: 'file', files: [entry('intro.mp3'), entry('script.pdf'), entry('notes.txt')] }, 'agent-1')
        await act(async () => container!.querySelector<HTMLButtonElement>('button[title="notes.txt"]')!.click())
        expect(container!.querySelector('[data-testid="lightbox"]')?.textContent).toBe('1:out/script.pdf,out/notes.txt')
    })

    it('keeps the player on when a pause cuts the start of the sound', async () => {
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('The play() request was interrupted by a call to pause()', 'AbortError'))
        const { button } = await show({ kind: 'file', files: [entry('intro.mp3')] }, 'agent-1')
        await act(async () => button('Play intro.mp3')!.click())
        expect(button('Play intro.mp3')?.disabled).toBe(false)
    })

    it('still offers the download of a file the browser cannot play', async () => {
        const { audios, button } = await show({ kind: 'file', files: [entry('intro.ogg')] }, 'agent-1')
        await act(async () => audios()[0].dispatchEvent(new Event('error')))
        expect(button('Play intro.ogg')?.disabled).toBe(true)
        expect(button('Download intro.ogg')).not.toBeNull()
    })

    it('turns the player off when nothing can fetch the file', async () => {
        const { audios, button } = await show({ kind: 'file', files: [entry('intro.mp3')] })
        expect(audios()[0].getAttribute('src')).toBeNull()
        expect(button('Play intro.mp3')?.disabled).toBe(true)
        expect(button('Download intro.mp3')).toBeNull()
        expect(container!.textContent).toContain('–:––')
    })
})
