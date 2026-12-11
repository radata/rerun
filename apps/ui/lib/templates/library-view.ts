import { TEMPLATE_CATEGORIES, type TemplateCategory, type TemplateConnector } from '@rerun/contracts'
import type { LibraryTemplate } from './library'

// What the library lists: whole coworkers, or the tasks their skills know how to do.
export type LibraryMode = 'coworkers' | 'use-cases'

export const LIBRARY_MODES: readonly LibraryMode[] = ['coworkers', 'use-cases']

// Where the library's rail points. Discover is the editorial home; every other view is one list.
export type LibraryView = { kind: 'discover' } | { kind: 'list'; mode: LibraryMode; category: TemplateCategory | null }

export const DISCOVER_VIEW: LibraryView = { kind: 'discover' }
export const COWORKERS_VIEW: LibraryView = { kind: 'list', mode: 'coworkers', category: null }

export function templatesInView(templates: LibraryTemplate[], view: LibraryView): LibraryTemplate[] {
    switch (view.kind) {
        case 'discover':
            return templates
        case 'list':
            return view.category ? templates.filter(t => t.category === view.category) : templates
    }
}

// A template with one agent reads best under that agent's name, "Inbound Lead Qualifier", which is
// short and says the job, with the title's longer sentence under it. With several, the title names
// the whole and the agents follow; with none yet, the tagline does.
export function templateHeadline(template: { title: string; tagline: string; agents: { name: string }[] }): { headline: string; subline: string } {
    const [only, ...others] = template.agents
    if (only && others.length === 0) return { headline: only.name, subline: template.title }
    if (only) return { headline: template.title, subline: template.agents.map(agent => agent.name).join(', ') }
    return { headline: template.title, subline: template.tagline }
}

export function matchesQuery(template: LibraryTemplate, query: string): boolean {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return [template.title, template.tagline, ...template.agents.map(agent => agent.name), ...template.connectors.map(connector => connector.name), ...template.tags].some(field => field.toLowerCase().includes(q))
}

// "Other" goes last whatever its size: it is the drawer, not a shelf anyone came for.
export function categoryCounts(templates: LibraryTemplate[]): { category: TemplateCategory; count: number }[] {
    return TEMPLATE_CATEGORIES.map(category => ({ category, count: templates.filter(t => t.category === category).length }))
        .filter(row => row.count > 0)
        .sort((a, b) => Number(a.category === 'other') - Number(b.category === 'other') || b.count - a.count)
}

type AppCount = { connector: TemplateConnector; count: number }

export function appCounts(templates: LibraryTemplate[]): AppCount[] {
    const bySlug = new Map<string, AppCount>()
    for (const connector of templates.flatMap(t => t.connectors)) {
        const entry = bySlug.get(connector.slug) ?? { connector, count: 0 }
        entry.count += 1
        bySlug.set(connector.slug, entry)
    }
    return [...bySlug.values()].sort((a, b) => b.count - a.count || a.connector.name.localeCompare(b.connector.name))
}

export type ViewerSignals = { category?: TemplateCategory | null; connectorSlugs?: string[] }

export function hasViewerSignals(signals: ViewerSignals): boolean {
    return (!!signals.category && signals.category !== 'other') || (signals.connectorSlugs?.length ?? 0) > 0
}

// What the onboarding told us outranks the editorial order, which still breaks ties: one point per
// app the viewer uses, two for their industry since that is the stronger signal of the two.
export function rankForViewer(templates: LibraryTemplate[], signals: ViewerSignals): LibraryTemplate[] {
    const apps = new Set(signals.connectorSlugs ?? [])
    const score = (t: LibraryTemplate) => (signals.category && signals.category !== 'other' && t.category === signals.category ? 2 : 0) + t.connectors.filter(c => apps.has(c.slug)).length + (t.featured ? 0.5 : 0)
    return [...templates].sort((a, b) => score(b) - score(a))
}

export function newestFirst(templates: LibraryTemplate[]): LibraryTemplate[] {
    return [...templates].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
}
