import { describe, expect, it } from 'vitest'
import { type LibraryRow, type LibraryTemplate, toLibraryTemplates } from './library'
import { appCounts, categoryCounts, COWORKERS_VIEW, matchesQuery, rankForViewer, templateHeadline, templatesInView } from './library-view'

const BASE_ROW: LibraryRow = {
    id: 't',
    slug: 't',
    title: 'Template',
    tagline: null,
    long_description: null,
    category: 'sales',
    tags: null,
    gallery: null,
    setup_minutes: 5,
    featured: false,
    status: 'published',
    agent_count: null,
    agents: [],
    connectors: [],
    agent_archives: [],
    published_at: null,
    card_image_dark_url: null,
    card_image_light_url: null,
}

function template(overrides: Partial<LibraryTemplate> = {}): LibraryTemplate {
    return { ...toLibraryTemplates([BASE_ROW])[0], ...overrides }
}

describe('rankForViewer', () => {
    it("ranks the viewer's industry and apps above the editorial order", () => {
        const hubspot = { slug: 'hubspot', name: 'HubSpot', icon: null }
        const templates = [template({ slug: 'featured', featured: true }), template({ slug: 'app', connectors: [hubspot] }), template({ slug: 'industry', category: 'legal' })]
        expect(rankForViewer(templates, { category: 'legal', connectorSlugs: ['hubspot'] }).map(t => t.slug)).toEqual(['industry', 'app', 'featured'])
    })
})

describe('templatesInView', () => {
    it('narrows a list to its category, and keeps everything without one', () => {
        const templates = [template({ slug: 'a', category: 'sales' }), template({ slug: 'b', category: 'legal' })]
        expect(templatesInView(templates, { kind: 'list', mode: 'coworkers', category: 'legal' }).map(t => t.slug)).toEqual(['b'])
        expect(templatesInView(templates, COWORKERS_VIEW)).toHaveLength(2)
    })
})

describe('matchesQuery', () => {
    it('finds a template by the name of an app it uses', () => {
        expect(matchesQuery(template({ connectors: [{ slug: 'gmail', name: 'Gmail', icon: null }] }), 'gmail')).toBe(true)
        expect(matchesQuery(template(), 'gmail')).toBe(false)
    })
})

describe('categoryCounts', () => {
    it('drops empty categories and files Other last whatever its size', () => {
        const templates = [template({ category: 'other' }), template({ category: 'other' }), template({ category: 'sales' })]
        expect(categoryCounts(templates)).toEqual([
            { category: 'sales', count: 1 },
            { category: 'other', count: 2 },
        ])
    })
})

describe('templateHeadline', () => {
    const agent = (name: string) => ({ key: name.toLowerCase(), name, role: '', description: '', connectorSlugs: [], setupRequired: false, skills: [], schedules: [], triggers: [], tools: [] })

    it("leads with the agent's name when the template is one agent", () => {
        expect(templateHeadline(template({ title: 'Qualify inbound leads', agents: [agent('Lead Qualifier')] }))).toEqual({ headline: 'Lead Qualifier', subline: 'Qualify inbound leads' })
    })

    it('leads with the title and lists the agents when there are several', () => {
        expect(templateHeadline(template({ title: 'Sales team', agents: [agent('Scout'), agent('Writer')] }))).toEqual({ headline: 'Sales team', subline: 'Scout, Writer' })
    })

    it('falls back on the tagline when no agent is captured yet', () => {
        expect(templateHeadline(template({ title: 'Soon', tagline: 'Coming up', agents: [] }))).toEqual({ headline: 'Soon', subline: 'Coming up' })
    })
})

describe('appCounts', () => {
    const gmail = { slug: 'gmail', name: 'Gmail', icon: null }
    const slack = { slug: 'slack', name: 'Slack', icon: null }
    const templates = [template({ slug: 'a', connectors: [gmail, slack] }), template({ slug: 'b', connectors: [gmail] })]

    it('counts the templates each app appears in, most used first', () => {
        expect(appCounts(templates).map(app => [app.connector.slug, app.count])).toEqual([
            ['gmail', 2],
            ['slack', 1],
        ])
    })
})
