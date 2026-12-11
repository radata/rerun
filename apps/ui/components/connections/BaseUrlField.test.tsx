// @vitest-environment happy-dom
import { OPENAI_EU_BASE_URL } from '@rerun/contracts'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { BaseUrlField } = await import('./BaseUrlField')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

type OnCommit = (value: string) => Promise<boolean>

function render(provider: 'openai' | 'openrouter', onCommit: OnCommit, baseUrl = '') {
    act(() => root.render(createElement(BaseUrlField, { provider, baseUrl, onCommit })))
}

const toggle = () => container.querySelector<HTMLButtonElement>('button[role="switch"]')!
const field = () => container.querySelector<HTMLInputElement>('input')

async function switchOn() {
    await act(async () => toggle().click())
}

async function typeAndLeave(value: string) {
    const input = field()!
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
}

describe('BaseUrlField', () => {
    it('keeps a refused suggestion in the open field, for a project of another region to replace', async () => {
        const onCommit = vi.fn<OnCommit>().mockResolvedValue(false)
        render('openai', onCommit)

        await switchOn()

        expect(onCommit).toHaveBeenCalledWith(OPENAI_EU_BASE_URL)
        expect(toggle().getAttribute('aria-checked')).toBe('true')
        expect(field()?.value).toBe(OPENAI_EU_BASE_URL)

        onCommit.mockResolvedValue(true)
        await typeAndLeave('https://us.api.openai.com/v1')
        expect(onCommit).toHaveBeenLastCalledWith('https://us.api.openai.com/v1')
    })

    it('goes back to the saved address when a typed one is refused', async () => {
        const onCommit = vi.fn<OnCommit>().mockResolvedValue(true)
        render('openai', onCommit)
        await switchOn()

        onCommit.mockResolvedValue(false)
        await typeAndLeave('https://us.api.openai.com/v1')

        expect(toggle().getAttribute('aria-checked')).toBe('false')
        expect(field()).toBeNull()
    })

    it('sends nothing when an OpenRouter router is switched on, until its address is typed', async () => {
        const onCommit = vi.fn<OnCommit>().mockResolvedValue(true)
        render('openrouter', onCommit)

        await switchOn()

        expect(onCommit).not.toHaveBeenCalled()
        expect(field()?.value).toBe('')
    })
})
