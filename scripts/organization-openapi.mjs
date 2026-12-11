#!/usr/bin/env node
// The API of an organization (`organizationApi` of @rerun/contracts) as an OpenAPI 3.1 document, the
// reference the docs site renders (apps/docs/api/organization/openapi.json).
//
//   pnpm organization:openapi           writes the document from the registry
//   pnpm organization:openapi --check   fails when the document lags behind the registry
//
// It reads the compiled registry: run `pnpm build:contracts` after changing it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { sorted } from './mobile-contract/openapi.mjs'
import { json, loadContracts, ROOT } from './mobile-contract/paths.mjs'

const OUTPUT = path.join(ROOT, 'apps/docs/api/organization/openapi.json')
const DOCS_DIRECTORY = 'api/organization/reference'

// Served over REST only: the MCP server lists each workspace tool as a tool of its own instead
// (REST_ONLY of apps/ui/ee/lib/organization-api/mcp.ts).
const REST_ONLY = new Set(['listWorkspaceTools', 'runWorkspaceTool'])

const TAGS = [
    { name: 'organization', label: 'Organization', description: 'The organization itself: its brand, its status, the workspaces it holds against the quantity paid for.' },
    { name: 'workspaces', label: 'Workspaces', description: 'One workspace per client: create, read, rename, archive, restore and delete them.' },
    { name: 'access', label: 'Access', description: 'What the clients of your workspaces may do: the defaults of the organization and the settings of each workspace.' },
    { name: 'models', label: 'Models', description: 'Where the coworkers of your workspaces get their models (the Rerun credit or your own OpenRouter key), your catalogue, and the models, cap and key of each workspace.' },
    { name: 'members', label: 'Members', description: 'The people of a client workspace and their pending invitations.' },
    { name: 'boxes', label: 'Boxes', description: 'The Boxes of a client workspace and who reaches each one.' },
    { name: 'coworkers', label: 'Coworkers', description: 'The coworkers of a client workspace.' },
    { name: 'templates', label: 'Templates', description: 'The templates of the organization, captured from its coworkers, and their installation in its workspaces.' },
    { name: 'workspace-tools', label: 'Workspace tools', description: 'Every other tool of the workspace MCP server, run in a client workspace.' },
    { name: 'credit', label: 'Credit and usage', description: 'The reserve of the organization, the credit it gives its workspaces and what they spend.' },
    { name: 'webhooks', label: 'Webhooks', description: 'Endpoints that hear the events of every workspace the organization runs.' },
    { name: 'team', label: 'Team', description: 'The owners and admins of the organization.' },
]

function tagOf(route) {
    const [first, , third] = route.split('/').filter(Boolean)
    if (first !== 'workspaces') return first === 'usage' ? 'credit' : first
    if (third === undefined || third === 'archive' || third === 'restore' || third === 'resize') return 'workspaces'
    if (third === 'invitations') return 'members'
    if (third === 'usage') return 'credit'
    if (third === 'tools') return 'workspace-tools'
    return third
}

function firstSentence(text) {
    const end = text.search(/\.(\s|$)/)
    return end < 0 ? text : text.slice(0, end + 1)
}

function titleOf(name) {
    const words = name.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`)
    return words.charAt(0).toUpperCase() + words.slice(1)
}

function schemaOf(z, schema, io) {
    const { $schema: _draft, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: 'any', reused: 'inline' })
    return rest
}

function parametersOf(z, op) {
    const parameters = []
    if (op.params) {
        const shape = schemaOf(z, z.object(op.params), 'input')
        for (const [name, schema] of Object.entries(shape.properties ?? {})) parameters.push({ name, in: 'path', required: true, schema })
    }
    if (op.query) {
        const shape = schemaOf(z, op.query, 'input')
        const required = new Set(shape.required ?? [])
        for (const [name, schema] of Object.entries(shape.properties ?? {})) {
            const { description, ...rest } = schema
            parameters.push({ name, in: 'query', required: required.has(name), ...(description ? { description } : {}), schema: rest })
        }
    }
    return parameters
}

function contentOf(contracts, name, op) {
    const lines = [`**Key**: ${op.access === 'read' ? 'Read only, or Read and write' : 'Read and write'}${op.ownerOnly ? ', owner only' : ''}.`]
    lines.push(REST_ONLY.has(name) ? '**MCP**: REST only. The MCP server lists each workspace tool as a tool of its own.' : `**MCP tool**: \`${contracts.organizationToolName(name)}\`.`)
    if (op.accountTool) lines.push(`Runs the workspace tool [\`${op.accountTool}\`](/api/tools/agents#${op.accountTool}) in the workspace and answers what it answers.`)
    return lines.join('\n\n')
}

function operationOf(z, contracts, name, op) {
    const success = { description: op.response === 'none' ? 'Done, nothing to answer.' : 'Success' }
    if (op.response !== 'none') success.content = { 'application/json': { schema: schemaOf(z, op.response, 'output') } }
    const failure = { description: 'A refusal, see [Errors](/api/organization/overview#errors).', content: { 'application/json': { schema: { $ref: '#/components/schemas/OrganizationApiError' } } } }
    const operation = {
        operationId: name,
        summary: firstSentence(op.description),
        description: op.description,
        tags: [tagOf(op.route)],
        security: [{ organizationKey: op.ownerOnly ? [op.access, 'owner'] : [op.access] }],
        parameters: parametersOf(z, op),
        responses: { [String(op.status)]: success, default: failure },
        'x-mint': { metadata: { title: titleOf(name), sidebarTitle: titleOf(name) }, content: contentOf(contracts, name, op) },
    }
    if (op.deprecated) operation.deprecated = true
    if (op.body) operation.requestBody = { required: true, content: { 'application/json': { schema: schemaOf(z, op.body, 'input') } } }
    return operation
}

async function organizationDocument() {
    const { contracts, z } = await loadContracts()
    if (!contracts.organizationApi) throw new Error('The compiled contracts have no organizationApi: run pnpm build:contracts first.')
    const paths = {}
    for (const [name, op] of Object.entries(contracts.organizationApi)) {
        paths[op.route] ??= {}
        paths[op.route][op.method.toLowerCase()] = operationOf(z, contracts, name, op)
    }
    const used = new Set(Object.values(contracts.organizationApi).map(op => tagOf(op.route)))
    const unknown = [...used].filter(tag => !TAGS.some(known => known.name === tag))
    if (unknown.length > 0) throw new Error(`No tag declared for ${unknown.join(', ')}: add it to TAGS.`)

    const document = sorted({
        openapi: '3.1.0',
        info: {
            title: 'Rerun organization API',
            version: '1',
            description: 'Run the workspaces of your clients from your own code: every operation of the organization API, generated from `organizationApi` of `packages/contracts/src/organization-api.ts`.',
        },
        servers: [
            { url: `https://app.rerun.build${contracts.ORGANIZATION_API_BASE}`, description: 'Rerun Cloud' },
            {
                url: `https://{address}${contracts.ORGANIZATION_API_BASE}`,
                description: 'The address of your organization, or a domain of your own',
                variables: { address: { default: 'your-agency.teamhq.cloud', description: 'The host your clients sign in at' } },
            },
        ],
        security: [{ organizationKey: [] }],
        paths,
        components: {
            securitySchemes: {
                organizationKey: {
                    type: 'http',
                    scheme: 'bearer',
                    description: `An API key of your organization, starting with \`${contracts.ORGANIZATION_API_KEY_PREFIX}\`. An owner creates it in the console, under **API**. Send it as \`Bearer ${contracts.ORGANIZATION_API_KEY_PREFIX}…\`.`,
                },
            },
            schemas: { OrganizationApiError: schemaOf(z, contracts.organizationApiErrorSchema, 'output') },
        },
    })
    // Tags keep the order the reference reads in, not the alphabet.
    return { ...document, tags: TAGS.filter(tag => used.has(tag.name)).map(tag => ({ name: tag.name, description: tag.description, 'x-group': tag.label })) }
}

function missingFromNavigation() {
    const docs = readFileSync(path.join(ROOT, 'apps/docs/docs.json'), 'utf8')
    return docs.includes(DOCS_DIRECTORY) ? [] : [`apps/docs/docs.json has no group generating ${DOCS_DIRECTORY} from this document.`]
}

const written = json(await organizationDocument())
const problems = missingFromNavigation()

if (process.argv.includes('--check')) {
    let current = ''
    try {
        current = readFileSync(OUTPUT, 'utf8')
    } catch {}
    if (current !== written) problems.push(`${path.relative(ROOT, OUTPUT)} lags behind the registry: run pnpm organization:openapi.`)
    for (const problem of problems) console.error(problem)
    process.exit(problems.length > 0 ? 1 : 0)
}

mkdirSync(path.dirname(OUTPUT), { recursive: true })
writeFileSync(OUTPUT, written)
console.log(`Wrote ${path.relative(ROOT, OUTPUT)}`)
for (const problem of problems) console.warn(problem)
