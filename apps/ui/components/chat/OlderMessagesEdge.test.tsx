// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})

type Observed = { callback: IntersectionObserverCallback; disconnected: boolean }
let observers: Observed[] = []
class FakeIntersectionObserver {
    private observed: Observed
    constructor(callback: IntersectionObserverCallback) {
        this.observed = { callback, disconnected: false }
        observers.push(this.observed)
    }
    observe() {}
    disconnect() {
        this.observed.disconnected = true
    }
}

const { OlderMessagesEdge } = await import('./OlderMessagesEdge')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    observers = []
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
})

function sized(element: HTMLElement, scrollHeight: number, clientHeight: number) {
    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => clientHeight })
}

// The conversation's scroller, with the edge at its top, `scrollHeight` tall in a view of 600.
function renderEdge(scrollHeight: number) {
    const onLoad = vi.fn()
    const scroller = document.createElement('div')
    sized(scroller, scrollHeight, 600)
    container.appendChild(scroller)
    const rootRef = createRef<HTMLElement | null>() as { current: HTMLElement | null }
    rootRef.current = scroller
    act(() => root.render(createElement(OlderMessagesEdge, { rootRef, olderLeft: true, loading: false, failed: false, loaded: 16, onLoad, onRetry: vi.fn() })))
    return { onLoad, scroller }
}

function edgeInView() {
    act(() => observers.filter(observed => !observed.disconnected).at(-1)?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver))
}

describe('OlderMessagesEdge', () => {
    it('reads nothing above while a chat that opens shows its top', () => {
        const { onLoad } = renderEdge(3000)
        edgeInView()
        expect(onLoad).not.toHaveBeenCalled()
    })

    it('reads the page before once the wheel turned up', () => {
        const { onLoad, scroller } = renderEdge(3000)
        edgeInView()
        act(() => scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })))
        edgeInView()
        expect(onLoad).toHaveBeenCalledTimes(1)
    })

    it('reads the page before once Shift+Space scrolled up', () => {
        const { onLoad, scroller } = renderEdge(3000)
        act(() => scroller.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true })))
        edgeInView()
        expect(onLoad).toHaveBeenCalledTimes(1)
    })

    it('does not take Space alone for a move up', () => {
        const { onLoad, scroller } = renderEdge(3000)
        act(() => scroller.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' })))
        edgeInView()
        expect(onLoad).not.toHaveBeenCalled()
    })

    it('does not take a wheel turned down for a move up', () => {
        const { onLoad, scroller } = renderEdge(3000)
        act(() => scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 })))
        edgeInView()
        expect(onLoad).not.toHaveBeenCalled()
    })

    it('reads on when the conversation is too short to scroll', () => {
        const { onLoad } = renderEdge(400)
        edgeInView()
        expect(onLoad).toHaveBeenCalledTimes(1)
    })
})
