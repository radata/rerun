import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { isRecord, SELF_IMPROVEMENT_KEYS, TOOL_KEYS } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'
import { FOREMAN_BOX_TOOL_DEFS, FOREMAN_CLIENT_TOOL_DEFS, FOREMAN_DOCS_TOOL_DEFS, FOREMAN_INBOX_TOOL_DEFS, FOREMAN_ONBOARDING_TOOL_DEFS, FOREMAN_SELF_TOOL_DEFS, FOREMAN_VAULT_TOOL_DEFS } from '@/lib/foreman/tool-defs'
import { ACCOUNT_TOOL_DEFS, ACCOUNT_TOOL_NAMES } from './account-tools'

function isObjectSchema(schema: Record<string, unknown>): boolean {
    return schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'))
}

// A tool that takes no arguments has no keys to list, and an open object that also takes a string
// (test_trigger's body) can still be sent as JSON text: only a record, or a nested object that is nothing
// but an object, is lost once closed.
function unlistedObjects(schema: unknown, at: string, nested = false): string[] {
    if (!isRecord(schema)) return []
    const own = isObjectSchema(schema) && (isRecord(schema.additionalProperties) || (nested && schema.type === 'object' && !isRecord(schema.properties))) ? [at] : []
    const properties = isRecord(schema.properties) ? Object.entries(schema.properties).flatMap(([key, child]) => unlistedObjects(child, `${at}.${key}`, true)) : []
    const variants = ['anyOf', 'oneOf'].flatMap(key => (Array.isArray(schema[key]) ? (schema[key] as unknown[]).flatMap((child, index) => unlistedObjects(child, `${at}.${key}[${index}]`, true)) : []))
    return [...own, ...properties, ...unlistedObjects(schema.items, `${at}[]`, true), ...variants]
}

// The server advertises one static list and dispatches through handler maps and chained switches. Nothing
// else ties them together, so a tool declared with no handler answers "Unknown tool" to a model that
// trusted tools/list, and a name declared twice silently shadows a handler.

const advertisedNames: string[] = ACCOUNT_TOOL_NAMES

const handledBySwitch = ['mcp-account.service.ts', 'mcp-knowledge.service.ts', 'mcp-brain-skills.service.ts', 'mcp-conversations.service.ts', 'mcp-publish.service.ts', 'mcp-library.service.ts', 'mcp-vault.service.ts', 'mcp-shares.service.ts'].flatMap(file =>
    [...readFileSync(path.resolve(import.meta.dirname, '../../app/api/_services', file), 'utf8').matchAll(/case '([a-z_]+)':/g)].map(match => match[1]),
)

const accountToolsDir = path.resolve(import.meta.dirname, '../../app/api/_services/mcp-account')
// The account server's own tools are entries of a `Record<string, AccountToolHandler>` per family.
const handledByFamily = readdirSync(accountToolsDir)
    .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .flatMap(file => [...readFileSync(path.join(accountToolsDir, file), 'utf8').matchAll(/^ {4}([a-z_]+): async /gm)].map(match => match[1]))

const handledNames = [...handledBySwitch, ...handledByFamily]

describe('account tool defs', () => {
    it('advertises every name once', () => {
        expect([...new Set(ACCOUNT_TOOL_NAMES)]).toHaveLength(ACCOUNT_TOOL_NAMES.length)
    })

    it('has a handler for every advertised tool', () => {
        expect(ACCOUNT_TOOL_NAMES.filter(name => !handledNames.includes(name))).toEqual([])
    })

    it('advertises every handled tool', () => {
        expect(handledNames.filter(name => !advertisedNames.includes(name))).toEqual([])
    })

    it('describes what each tool does, for the calling model', () => {
        expect(ACCOUNT_TOOL_DEFS.filter(tool => tool.description.length < 40)).toEqual([])
    })

    // A handler asking for an agreement the schema never mentions is a call that can only fail
    // once, be read as a refusal, and be abandoned.
    it('advertises the confirm flag on every tool that asks for one', () => {
        const gated = [
            'delete_agent',
            'delete_skill',
            'delete_schedule',
            'delete_trigger',
            'detach_connector',
            'create_agent_share',
            'revoke_agent_share',
            'delete_vault_entry',
            'delete_box',
            'delete_memory',
            'delete_brain_page',
            'delete_brain_skill',
            'delete_conversation',
            'unpublish_page',
        ]
        const missing = gated.filter(name => {
            const tool = ACCOUNT_TOOL_DEFS.find(candidate => candidate.name === name) as { inputSchema: { properties: Record<string, { type?: string }> } } | undefined
            return tool?.inputSchema.properties.confirm?.type !== 'boolean'
        })
        expect(missing).toEqual([])
    })

    // Models copy what these descriptions suggest: an example of a switched-off family, or a
    // warning that the defaults are risky, became coworkers created without their shell, browser
    // or self-improvement while the user had asked for none of it (RER-253).
    describe.each(['create_agent', 'update_agent'])('%s capabilities', name => {
        const tool = ACCOUNT_TOOL_DEFS.find(candidate => candidate.name === name) as {
            description: string
            inputSchema: { properties: Record<string, { description?: string }> }
        }
        const texts = [tool.description, tool.inputSchema.properties.tools.description ?? '', tool.inputSchema.properties.selfImprovement.description ?? '']

        it('switches a capability off only when the user explicitly asks', () => {
            expect(tool.inputSchema.properties.tools.description).toMatch(/explicitly asks/)
            expect(tool.inputSchema.properties.selfImprovement.description).toMatch(/explicitly asks/)
        })

        it('never recommends switching one off', () => {
            expect(texts.filter(text => /pass selfImprovement explicitly|pins the coworker/i.test(text))).toEqual([])
        })

        it('ties every switched-off example to a request of the user', () => {
            expect(texts.filter(text => /": false/.test(text) && !/the user (said|asked)/i.test(text))).toEqual([])
        })
    })

    // The Chief of Staff's engine sends these schemas through an AI SDK that closes every object
    // (`additionalProperties: false`): an object whose keys are not listed reaches the model with `{}` as
    // its only value, and a model that follows the schema can never fill it (RER-742).
    it('lists the keys of every object a model fills', () => {
        const defs = [...ACCOUNT_TOOL_DEFS, ...FOREMAN_VAULT_TOOL_DEFS, ...FOREMAN_BOX_TOOL_DEFS, ...FOREMAN_SELF_TOOL_DEFS, ...FOREMAN_DOCS_TOOL_DEFS, ...FOREMAN_INBOX_TOOL_DEFS, ...FOREMAN_ONBOARDING_TOOL_DEFS, ...FOREMAN_CLIENT_TOOL_DEFS]
        expect(defs.flatMap(def => unlistedObjects(def.inputSchema, def.name))).toEqual([])
    })

    it.each(['create_agent', 'update_agent'])('%s names every capability switch', name => {
        const properties = (ACCOUNT_TOOL_DEFS.find(candidate => candidate.name === name)?.inputSchema as { properties: Record<string, { properties: object }> }).properties
        expect(Object.keys(properties.tools.properties)).toEqual(TOOL_KEYS)
        expect(Object.keys(properties.selfImprovement.properties)).toEqual(SELF_IMPROVEMENT_KEYS)
    })

    it('advertises paginated skill reference reads', () => {
        const read = ACCOUNT_TOOL_DEFS.find(tool => tool.name === 'read_skill_file') as {
            description: string
            inputSchema: { properties: { offset?: { type: string; minimum?: number } } }
        }
        expect(read.inputSchema.properties.offset).toMatchObject({ type: 'integer', minimum: 0 })
        expect(read.description).toContain('nextOffset')
    })
})
