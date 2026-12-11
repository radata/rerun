// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useDetailsColumn } from './useDetailsOpen'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLElement

function Probe({ owner, wanted }: { owner: string | null; wanted: boolean }) {
    const { mounted, slides } = useDetailsColumn(owner, wanted, owner !== null && wanted)
    return createElement('output', null, JSON.stringify({ mounted, slides }))
}

function render(owner: string | null, wanted: boolean): { mounted: boolean; slides: boolean } {
    act(() => root.render(createElement(Probe, { owner, wanted })))
    return JSON.parse(container.textContent ?? '')
}

beforeEach(() => {
    container = document.createElement('div')
    root = createRoot(container)
})

afterEach(() => act(() => root.unmount()))

describe('useDetailsColumn', () => {
    it('is simply there when open with the page', () => {
        expect(render('ada', true)).toEqual({ mounted: true, slides: false })
    })

    it('mounts on the first open and slides when the card is toggled for whoever holds the middle', () => {
        expect(render('ada', false)).toEqual({ mounted: false, slides: false })
        expect(render('ada', true)).toEqual({ mounted: true, slides: true })
        expect(render('ada', false)).toEqual({ mounted: true, slides: true })
    })

    // RER-356: going from a coworker to the Chief of Staff with the card open slid it in again.
    it('swaps in place when someone else takes the middle with the card open', () => {
        render('ada', false)
        render('ada', true)
        expect(render(null, true)).toEqual({ mounted: true, slides: false })
        expect(render('grace', true)).toEqual({ mounted: true, slides: false })
    })

    it('does not slide when the middle changes and the card opens at once', () => {
        render(null, false)
        expect(render('ada', true)).toEqual({ mounted: true, slides: false })
    })

    it('keeps its answer until the next change', () => {
        render('ada', false)
        render('ada', true)
        expect(render('ada', true)).toEqual({ mounted: true, slides: true })
    })
})
