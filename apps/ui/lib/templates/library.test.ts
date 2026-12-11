import { describe, expect, it } from 'vitest'
import { EMPTY_LIBRARY_FILTERS, type LibraryFilters, type LibraryRow, type LibraryTemplate, filterTemplates, toLibraryTemplates } from './library'

function row(overrides: Partial<LibraryRow> = {}): LibraryRow {
    return {
        id: 't1',
        slug: 'kit',
        title: 'Kit',
        tagline: null,
        long_description: null,
        category: 'sales',
        tags: null,
        gallery: null,
        setup_minutes: 5,
        featured: false,
        status: 'published',
        agent_count: null,
        agents: [{ key: 'scout', name: 'Scout' }],
        connectors: [{ slug: 'hubspot', name: 'HubSpot', icon: null }],
        agent_archives: [{ agentKey: 'scout', path: 'private/path.tar.gz', bytes: 1, capturedAt: 't' }],
        published_at: null,
        card_image_dark_url: null,
        card_image_light_url: null,
        ...overrides,
    }
}

describe('toLibraryTemplates', () => {
    it('fills the nullable text and lists and exposes archive names, never their paths', () => {
        const [template] = toLibraryTemplates([row()])
        expect(template).toMatchObject({ tagline: '', longDescription: '', tags: [], gallery: [], agentCount: 0, archiveAgentNames: ['Scout'] })
        expect(JSON.stringify(template)).not.toContain('private/path')
    })

    it('puts featured templates first and keeps the read order otherwise', () => {
        const rows = [row({ id: 'a' }), row({ id: 'b', featured: true }), row({ id: 'c' }), row({ id: 'd', featured: true })]
        expect(toLibraryTemplates(rows).map(t => t.id)).toEqual(['b', 'd', 'a', 'c'])
    })
})

function template(overrides: Partial<LibraryTemplate> = {}): LibraryTemplate {
    return { ...toLibraryTemplates([row()])[0], ...overrides }
}

const filters = (overrides: Partial<LibraryFilters>): LibraryFilters => ({ ...EMPTY_LIBRARY_FILTERS, ...overrides })

describe('filterTemplates', () => {
    it('shows only published templates when no status is asked for', () => {
        const list = [template({ id: 'pub' }), template({ id: 'draft', status: 'draft' }), template({ id: 'unlisted', status: 'unlisted' })]
        expect(filterTemplates(list, EMPTY_LIBRARY_FILTERS).map(t => t.id)).toEqual(['pub'])
    })

    it('lets an admin ask for exactly the statuses they want', () => {
        const list = [template({ id: 'pub' }), template({ id: 'unlisted', status: 'unlisted' }), template({ id: 'draft', status: 'draft' })]
        expect(filterTemplates(list, filters({ statuses: ['unlisted'] })).map(t => t.id)).toEqual(['unlisted'])
    })

    it('widens inside the app dimension and narrows it against the statuses', () => {
        const list = [
            template({ id: 'hubspot' }),
            template({ id: 'stripe', connectors: [{ slug: 'stripe', name: 'Stripe', icon: null }] }),
            template({ id: 'notion', connectors: [{ slug: 'notion', name: 'Notion', icon: null }] }),
            template({ id: 'draft-hubspot', status: 'draft' }),
        ]
        expect(filterTemplates(list, filters({ connectorSlugs: ['hubspot', 'stripe'] })).map(t => t.id)).toEqual(['hubspot', 'stripe'])
        expect(filterTemplates(list, filters({ connectorSlugs: ['hubspot'], statuses: ['draft'] })).map(t => t.id)).toEqual(['draft-hubspot'])
    })
})
