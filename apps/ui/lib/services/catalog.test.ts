import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

import { compileServiceParts } from './compiler'
import { type ServiceManifest, isPaidApp, serviceManifestSchema, takesSeveralAccounts, usesInstances } from './manifest'

vi.mock('@/app/api/_services/chat.service', () => ({ resolveAgentTarget: vi.fn() }))
vi.mock('@/lib/composio/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/composio/client')>()), deleteConnectedAccount: vi.fn() }))

const NOTHING_TO_CONNECT = ['autodesk', 'clerk', 'crypto-com', 'godaddy', 'malwarebytes', 'microsoft', 'mozilla', 'nuxt', 'solana', 'trivago', 'ziprecruiter']

// Each row of the seed is one line of SQL literals, its manifest the first that is a JSON object.
function seededManifests(): ServiceManifest[] {
    const seed = readFileSync(fileURLToPath(new URL('../../../../supabase/seed.sql', import.meta.url)), 'utf8')
    return seed
        .split('\n')
        .filter(line => line.startsWith("('"))
        .flatMap(line => {
            const literal = [...line.matchAll(/'((?:[^']|'')*)'/g)].map(match => match[1].replaceAll("''", "'")).find(text => text.startsWith('{'))
            return literal ? [serviceManifestSchema.parse(JSON.parse(literal))] : []
        })
}

function paidManifest(slug: string, appSlug: string): ServiceManifest {
    const serverName = slug.replace('-', '_')
    return serviceManifestSchema.parse({ slug, name: slug, authMethods: [{ id: 'app', kind: 'app', app: { appSlug }, mcpServers: [{ name: serverName, transport: 'http', url: `\${RERUN_HUB_BASE_URL}/api/mcp/apps/${appSlug}` }] }] })
}

const catalog = [...seededManifests(), paidManifest('linkedin-pro', 'linkedin'), paidManifest('whatsapp-pro', 'whatsapp')]

function compiledAs(manifest: ServiceManifest, methodId: string, instanceId: string) {
    const method = manifest.authMethods.find(candidate => candidate.id === methodId)
    const values = Object.fromEntries((method?.inputs ?? []).map(input => [input.key, `${input.key}-of-${instanceId}`]))
    return compileServiceParts(manifest, values, methodId, '${RERUN_AGENT_ID}', { instanceId, label: `Account ${instanceId}` })
}

describe('the whole catalog', () => {
    it('is read from the seed', () => {
        expect(catalog.length).toBeGreaterThan(200)
    })

    it('lets a coworker hold several accounts of every app that has one', () => {
        expect(catalog.filter(manifest => !takesSeveralAccounts(manifest)).map(manifest => manifest.slug).sort()).toEqual(NOTHING_TO_CONNECT)
    })

    it('makes each account an instance, except for the paid apps, which keep one connector', () => {
        const single = catalog.filter(manifest => takesSeveralAccounts(manifest) && !usesInstances(manifest))
        expect(single.map(manifest => manifest.slug).sort()).toEqual(['linkedin-pro', 'whatsapp-pro'])
        expect(single.every(isPaidApp)).toBe(true)
    })

    // Lovable only lets the clients of its own list sign in to its MCP server, and Rerun is not one.
    it('connects Lovable with a key alone, and says what the key needs next to its field', () => {
        const lovable = catalog.find(manifest => manifest.slug === 'lovable')
        expect(lovable?.authMethods).toMatchObject([{ kind: 'key', mcpServers: [], inputs: [{ key: 'LOVABLE_API_KEY', secret: true, required: true }] }])
        expect(lovable?.authMethods[0].inputs[0].help).toMatch(/Business or Enterprise.*owner or admin.*cannot create a project/)
    })

    // Brevo's MCP server reads a dedicated MCP key (base64 JSON, `eyJ…`); a classic `xkeysib-` key is refused as an unknown session.
    it('connects Brevo with its MCP key, never hinting at the classic xkeysib- key', () => {
        const input = catalog.find(manifest => manifest.slug === 'brevo')?.authMethods[0].inputs[0]
        expect(input).toMatchObject({ key: 'BREVO_MCP_TOKEN', placeholder: 'eyJ…' })
        expect(input?.help).toMatch(/\*\*Create MCP server API key\*\*.*not the classic `xkeysib-` key/)
    })

    // Intuit's own MCP server answers 403 to every client but its partners, Claude's connector among them.
    it("connects QuickBooks through Composio, never through Intuit's closed MCP server", () => {
        const quickbooks = catalog.find(manifest => manifest.slug === 'intuit')
        expect(quickbooks?.authMethods).toMatchObject([{ kind: 'composio', composio: { toolkit: 'quickbooks' }, mcpServers: [{ url: '${RERUN_HUB_BASE_URL}/api/mcp/composio/intuit' }] }])
        expect(JSON.stringify(catalog)).not.toContain('ai-inc.quickbooks.intuit.com')
        const allowedTools = quickbooks?.authMethods[0].composio?.allowedTools ?? []
        const namedTools = quickbooks?.skills.flatMap(skill => skill.body.match(/QUICKBOOKS_[A-Z_]+/g) ?? []) ?? []
        expect(namedTools.filter(tool => !allowedTools.includes(tool))).toEqual([])
    })

    it('lets a coworker reach, read and file into nested Outlook folders, never delete one', () => {
        const outlook = catalog.find(manifest => manifest.slug === 'outlook')
        const allowedTools = outlook?.authMethods[0].composio?.allowedTools ?? []
        expect(allowedTools).toEqual(expect.arrayContaining(['OUTLOOK_LIST_CHILD_MAIL_FOLDERS', 'OUTLOOK_CREATE_USER_MAIL_FOLDERS_CHILD_FOLDERS', 'OUTLOOK_LIST_MESSAGES', 'OUTLOOK_MOVE_MESSAGE']))
        expect(allowedTools.filter(tool => tool.startsWith('OUTLOOK_DELETE_') && tool.includes('FOLDER'))).toEqual([])
        const namedTools = outlook?.skills.flatMap(skill => skill.body.match(/OUTLOOK_[A-Z_]+/g) ?? []) ?? []
        expect(namedTools).toContain('OUTLOOK_LIST_CHILD_MAIL_FOLDERS')
        expect(namedTools.filter(tool => !allowedTools.includes(tool))).toEqual([])
    })

    it('lets a coworker list the Gmail sending addresses, never change one', () => {
        const gmail = catalog.find(manifest => manifest.slug === 'gmail')
        const allowedTools = gmail?.authMethods[0].composio?.allowedTools ?? []
        expect(allowedTools).toEqual(expect.arrayContaining(['GMAIL_LIST_SEND_AS', 'GMAIL_SEND_EMAIL', 'GMAIL_CREATE_EMAIL_DRAFT']))
        expect(allowedTools.filter(tool => tool.includes('SEND_AS') && tool !== 'GMAIL_LIST_SEND_AS')).toEqual([])
        const namedTools = gmail?.skills.flatMap(skill => skill.body.match(/GMAIL_[A-Z_]+/g) ?? []) ?? []
        expect(namedTools).toContain('GMAIL_LIST_SEND_AS')
        expect(namedTools.filter(tool => !allowedTools.includes(tool))).toEqual([])
    })

    it('lets a coworker add and fix the subtitle tracks of a YouTube video, never delete one', () => {
        const youtube = catalog.find(manifest => manifest.slug === 'youtube')
        const allowedTools = youtube?.authMethods[0].composio?.allowedTools ?? []
        expect(allowedTools).toEqual(expect.arrayContaining(['YOUTUBE_UPLOAD_CAPTION_TRACK', 'YOUTUBE_UPLOAD_CAPTION_MEDIA', 'YOUTUBE_UPDATE_CAPTION']))
        expect(allowedTools).not.toContain('YOUTUBE_DELETE_CAPTION_TRACK')
        const namedTools = youtube?.skills.flatMap(skill => skill.body.match(/YOUTUBE_[A-Z0-9_]+/g) ?? []) ?? []
        expect(namedTools.filter(tool => !allowedTools.includes(tool))).toEqual([])
    })

    // Every carousel that failed with "Invalid parameter" passed both the app-scoped id GET_USER_INFO
    // returns and share_to_feed, which Meta reads on Reels only (RER-945).
    it('has a coworker pass "me" as the Instagram account and leave share_to_feed out of a carousel', () => {
        const body = catalog.find(manifest => manifest.slug === 'instagram')?.skills[0]?.body ?? ''
        expect(body).toContain('`ig_user_id: "me"` to every tool that asks for it, never the `id`')
        expect(body).not.toContain('numeric account id it returns')
        expect(body).toMatch(/Carousel .*CREATE_CAROUSEL_CONTAINER.* Never pass `share_to_feed`: it is for Reels only\./)
    })

    // cob-shopify-mcp ships a whole fulfillment order at a time; Rerun's fork takes the lines to ship (RER-981).
    it('lets a coworker ship a Shopify order, whole or line by line, with the scopes it needs asked at connection', () => {
        const shopify = catalog.find(manifest => manifest.slug === 'shopify')
        const methods = shopify?.authMethods ?? []
        expect(methods.map(method => method.id)).toEqual(['client_credentials', 'default'])
        for (const method of methods) {
            const [server] = method.mcpServers
            expect(server.args).toEqual(['-y', 'github:Rerun-build/cob-shopify-mcp#v0.12.1-rerun.1', 'start'])
            const disabled = server.env.COB_SHOPIFY_DISABLE.split(',')
            expect(disabled.filter(tool => ['create_fulfillment', 'update_fulfillment_tracking', 'get_fulfillment_orders', 'get_order_fulfillment_status'].includes(tool))).toEqual([])
        }
        const guide = methods[0].inputs.find(input => input.key === 'SHOPIFY_CLIENT_ID')?.guide ?? ''
        for (const scope of ['read_merchant_managed_fulfillment_orders', 'write_merchant_managed_fulfillment_orders', 'read_third_party_fulfillment_orders', 'write_third_party_fulfillment_orders']) expect(guide).toContain(`\`${scope}\``)
        const body = shopify?.skills[0]?.body ?? ''
        expect(body).toMatch(/`get_fulfillment_orders`.*`create_fulfillment`.*`line_items`.*`notify_customer: true` only when the user asked/)
    })

    const compiled = catalog.filter(usesInstances).flatMap(manifest => manifest.authMethods.map(method => ({ slug: manifest.slug, methodId: method.id, manifest })))

    it.each(compiled)('keeps two accounts of $slug ($methodId) apart', ({ manifest, methodId }) => {
        const first = compiledAs(manifest, methodId, 'aaaaaa')
        const second = compiledAs(manifest, methodId, 'bbbbbb')

        const names = (parts: typeof first) => [...parts.servers.map(server => server.name), ...Object.keys(parts.env)]
        expect(names(first).filter(name => names(second).includes(name))).toEqual([])

        const sharedBodies = second.skills.filter(skill => first.skills.some(other => other.name === skill.name))
        for (const skill of sharedBodies) expect(first.skills.find(other => other.name === skill.name)?.body).toBe(skill.body)

        // A variable no server reads only reaches the model through a skill that names it.
        const servers = JSON.stringify(second.servers)
        const bodies = second.skills.map(skill => skill.body).join('\n')
        for (const [variable, value] of Object.entries(second.env)) if (!servers.includes(variable) && !servers.includes(value)) expect(bodies).toContain(variable)
        for (const value of Object.values(first.env)) expect(bodies).not.toContain(value)
    })
})
