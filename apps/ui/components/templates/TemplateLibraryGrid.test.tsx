// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryTemplate } from '@/lib/templates/library'

vi.mock('@rerun/ui/motion', async original => ({ ...(await original<object>()), usePrefersReducedMotion: () => false }))
vi.mock('@/components/templates/TemplateTile', () => ({ TemplateTile: ({ template }: { template: LibraryTemplate }) => createElement('span', { 'data-tile': template.slug }) }))
vi.mock('@/components/templates/TemplateLibraryEmpty', () => ({ TemplateLibraryEmpty: () => null }))
// Each cell's entrance and layout props are written on the element, where the test reads them.
vi.mock('motion/react', async original => {
    const actual = await original<typeof import('motion/react')>()
    const recorded = (tag: string) =>
        function RecordedMotion({ initial, layout, layoutDependency, children }: { initial?: unknown; layout?: unknown; layoutDependency?: unknown; children?: ReactNode }) {
            return createElement(tag, { 'data-initial': JSON.stringify(initial ?? null), 'data-layout': JSON.stringify(layout ?? null), 'data-layout-dependency': JSON.stringify(layoutDependency ?? null) }, children)
        }
    const byTag = new Map<string, ReturnType<typeof recorded>>()
    const componentOf = (tag: string) => byTag.get(tag) ?? byTag.set(tag, recorded(tag)).get(tag)!
    return { ...actual, motion: new Proxy({}, { get: (_, tag: string) => componentOf(tag) }) }
})

const { TemplateLibraryGrid } = await import('./TemplateLibraryGrid')

// The size of the production library on 11/12/2026, when "See all" froze the app (RER-1004).
const LIBRARY_SIZE = 113

const templates = Array.from({ length: LIBRARY_SIZE }, (_, i) => ({ slug: `template-${i}` }) as LibraryTemplate)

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

function renderGrid(searching: boolean, { shown = templates, selectedSlug = null as string | null } = {}) {
    act(() =>
        root.render(
            createElement(TemplateLibraryGrid, { templates: shown, selectedSlug, showStatus: () => false, onSelectTemplate: () => {}, empty: false, filtered: false, revealKey: 'all', searching }),
        ),
    )
    return [...container.querySelectorAll('[data-tile]')].map(tile => tile.parentElement!)
}

describe('the template grid of "See all"', () => {
    it('plays the entrance on the first cards only, the rest lands still', () => {
        const cells = renderGrid(false)

        expect(cells).toHaveLength(LIBRARY_SIZE)
        const entering = cells.filter(cell => cell.getAttribute('data-initial') !== 'false')
        expect(entering).toHaveLength(12)
        expect(entering).toEqual(cells.slice(0, 12))
    })

    it('keeps the cells from measuring their layout while browsing', () => {
        const dependencies = (cells: HTMLElement[]) => new Set(cells.map(cell => cell.getAttribute('data-layout-dependency')))

        const browsing = renderGrid(false)
        expect(browsing.every(cell => cell.getAttribute('data-layout') === '"position"')).toBe(true)
        expect(dependencies(browsing)).toEqual(new Set(['""']))
        expect(dependencies(renderGrid(false, { selectedSlug: 'template-3' }))).toEqual(new Set(['""']))
    })

    // motion reads `layout` only when a cell mounts: a search that starts on a grid already drawn moves
    // its cards through the dependency, never through `layout` (review of RER-1004).
    it('lets a search move the cards that stay', () => {
        renderGrid(false)
        const narrowed = renderGrid(true, { shown: templates.slice(0, 40) })
        const narrowedDependency = narrowed[0].getAttribute('data-layout-dependency')
        const narrowedFurtherDependency = renderGrid(true, { shown: templates.slice(0, 20) })[0].getAttribute('data-layout-dependency')

        expect(narrowed.every(cell => cell.getAttribute('data-layout') === '"position"')).toBe(true)
        expect(narrowedDependency).not.toBe('""')
        expect(narrowedFurtherDependency).not.toBe(narrowedDependency)
    })
})
