// @vitest-environment happy-dom
import { act, createElement, type ReactNode, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VaultCatalogApp } from '@/app/api/_services/vault-install.service'

// The size of the production catalog on 11/12/2026, when the Add page of the Vault froze the app
// (RER-1004).
const CATALOG_SIZE = 269
const catalog: VaultCatalogApp[] = Array.from({ length: CATALOG_SIZE }, (_, i) => ({ slug: `app-${i}`, name: `App ${i}`, icon: null, category: 'other', summary: '', multiInstance: false, thirdParty: false, authMethods: [] }))

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }))
const vaultCatalogAction = vi.fn(async (): Promise<{ ok: true; result: VaultCatalogApp[] } | { ok: false; error: string }> => ({ ok: true, result: catalog }))
vi.mock('@/app/api/_actions/vault.actions', () => ({ vaultCatalogAction: () => vaultCatalogAction() }))
// One function for the whole run, as the real hook memoises it: a new one per render would refetch the catalog on every render.
const errorText = () => 'error'
vi.mock('@/hooks/useErrorText', () => ({ useErrorText: () => errorText }))
vi.mock('@/components/services/ServiceConfigForm', () => ({ ServiceConfigForm: () => null }))
vi.mock('@/components/services/service-setup-driver', () => ({ ServiceSetupDriverProvider: ({ children }: { children: ReactNode }) => children }))
vi.mock('./VaultAddOther', () => ({ VaultAddMcp: () => null, VaultAddSecret: () => null }))
vi.mock('@/components/services/ThirdPartyFilter', () => ({
    CatalogSearchBar: ({ children }: { children: ReactNode }) => children,
    CatalogAppTitle: ({ name }: { name: string }) => name,
    FilteredOutNotice: () => null,
    usePremiumFilterOffered: () => false,
}))
vi.mock('@/components/ui/panel-row', () => ({ PanelRow: ({ title }: { title: ReactNode }) => createElement('div', { 'data-row': '' }, title) }))
vi.mock('@rerun/ui/primitives', async original => ({
    ...(await original<object>()),
    ScrollFade: ({ scrollRef, children }: { scrollRef?: RefObject<HTMLDivElement | null>; children: ReactNode }) => createElement('div', { ref: scrollRef }, children),
}))

type Observed = { callback: IntersectionObserverCallback; disconnected: boolean; target: Element | null }
let observers: Observed[] = []
class FakeIntersectionObserver {
    private observed: Observed
    constructor(callback: IntersectionObserverCallback) {
        this.observed = { callback, disconnected: false, target: null }
        observers.push(this.observed)
    }
    observe(target: Element) {
        this.observed.target = target
    }
    disconnect() {
        this.observed.disconnected = true
    }
}

const { VaultAddApp } = await import('./VaultAddApp')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    observers = []
    vaultCatalogAction.mockClear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
})

const rows = () => container.querySelectorAll('[data-row]').length

async function settle(ms = 0) {
    await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
    })
}

async function openCatalog() {
    act(() => root.render(createElement(VaultAddApp, { kind: 'app', onKind: () => {}, onPick: () => {}, onAdded: async () => {}, onChanged: async () => {}, onPaidApp: () => {} })))
    await settle()
}

async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

async function reachTheEnd() {
    // An observer left on a sentinel React has already removed never sees the end of the list again.
    const live = observers.filter(observer => !observer.disconnected && observer.target?.isConnected).at(-1)
    await act(async () => live?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver))
}

describe('the apps catalog of the Vault', () => {
    it('draws one page of apps, not the whole catalog', async () => {
        await openCatalog()
        expect(rows()).toBe(60)
    })

    it('draws the next page once the end of the list comes into view', async () => {
        await openCatalog()
        await reachTheEnd()
        expect(rows()).toBe(120)
    })

    it('starts again from one page on a new search', async () => {
        await openCatalog()
        await reachTheEnd()
        const search = container.querySelector('input')!
        await type(search, 'gmail')
        await settle(300)
        expect(rows()).toBe(60)
    })

    it('still draws the next page after a search that failed', async () => {
        await openCatalog()
        const search = container.querySelector('input')!
        vaultCatalogAction.mockResolvedValueOnce({ ok: false, error: 'boom' })
        await type(search, 'gm')
        await settle(300)
        expect(rows()).toBe(0)

        await type(search, '')
        await settle()
        expect(rows()).toBe(60)
        await reachTheEnd()
        expect(rows()).toBe(120)
    })
})
