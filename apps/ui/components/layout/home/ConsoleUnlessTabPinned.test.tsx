// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tab = vi.hoisted(() => ({ atLoad: null as number | null, inUrl: null as number | null, clear: vi.fn() }))

vi.mock('@/lib/workspace/tab-workspace', () => ({ tabWorkspaceAtLoad: () => tab.atLoad, readUrlWorkspace: () => tab.inUrl, clearTabWorkspace: tab.clear }))

const { ConsoleUnlessTabPinned } = await import('./ConsoleUnlessTabPinned')

let root: Root
const replace = vi.fn()

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    tab.atLoad = null
    tab.inUrl = null
    tab.clear.mockReset()
    replace.mockReset()
    vi.spyOn(window.location, 'replace').mockImplementation(replace)
    root = createRoot(document.createElement('div'))
})

afterEach(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
})

function mount() {
    act(() => root.render(createElement(ConsoleUnlessTabPinned)))
}

describe("the organization's team arriving after it opened a client", () => {
    it('sends a new tab to the console', () => {
        mount()
        expect(replace).toHaveBeenCalledWith('/organization')
    })

    // The session pins the client as the page mounts; kept, the next arrival in this tab would stay there.
    it('leaves without the client the page pinned', () => {
        mount()
        expect(tab.clear).not.toHaveBeenCalled()
        window.dispatchEvent(new Event('pagehide'))
        expect(tab.clear).toHaveBeenCalledOnce()
    })

    it('keeps a reload in the workspace the tab was already in', () => {
        tab.atLoad = 7
        mount()
        window.dispatchEvent(new Event('pagehide'))
        expect(replace).not.toHaveBeenCalled()
        expect(tab.clear).not.toHaveBeenCalled()
    })

    it('opens the workspace the link names', () => {
        tab.inUrl = 7
        mount()
        expect(replace).not.toHaveBeenCalled()
    })
})
