import { z } from 'zod'

import type { HubMethod } from './hub-endpoint.js'
import { workspaceRoleSchema } from './board.js'
import { CREDITS_PER_USD } from './credits.js'
import { workspaceModelSettingsSchema } from './organization-models.js'
import { organizationThemeSchema } from './theme-variables.js'
import { MACHINE_SIZES, MACHINE_SPECS, type MachineSize } from './machine.js'
import { machinePriceCents } from './billing.js'

// The constants, errors and schemas of the organization API (organization-api.ts), and how one of its
// operations is declared.

export const ORGANIZATION_API_BASE = '/api/organization/v1'

export const ORGANIZATION_MCP_PATH = '/api/mcp/organization'

// Told apart from a workspace key (`rk_`) at a glance, in a log or a leak report.
export const ORGANIZATION_API_KEY_PREFIX = 'rko_'

// A read key lists and reads; a write key also changes. The console creates both.
export const ORGANIZATION_API_ACCESS = ['read', 'write'] as const
export type OrganizationApiAccess = (typeof ORGANIZATION_API_ACCESS)[number]

export const ORGANIZATION_API_ERROR_CODES = [
    'unauthorized',
    'forbidden',
    'not_found',
    'method_not_allowed',
    'invalid_request',
    'read_only_key',
    'organization_suspended',
    'workspace_limit_reached',
    'rate_limited',
    'conflict',
    'refused',
    'internal',
] as const
export type OrganizationApiErrorCode = (typeof ORGANIZATION_API_ERROR_CODES)[number]

// The body of every failure. `reason` is the hub's own code for a refusal (`seatLimit`,
// `alreadyMember`…), stable enough to branch on; `message` is English, meant for a person.
export const organizationApiErrorSchema = z.object({
    error: z.object({
        code: z.enum(ORGANIZATION_API_ERROR_CODES),
        message: z.string(),
        reason: z.string().optional(),
        issues: z.array(z.unknown()).optional(),
    }),
})
export type OrganizationApiError = z.infer<typeof organizationApiErrorSchema>

// Booleans and numbers reach a REST route as query strings and an MCP tool as JSON: both read.
export const queryBoolean = () => z.preprocess(value => (value === 'true' ? true : value === 'false' ? false : value), z.boolean())
export const confirmation = z.preprocess(value => (value === 'true' ? true : value), z.literal(true)).describe('Must be true: the change cannot be undone.')

export const organizationWorkspaceIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)

// The partner's own id for a client, unique within the organization: a second creation with the same
// one answers the workspace already made instead of a new one.
export const externalIdSchema = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\p{C}]+$/u, 'No control characters')

export const emailSchema = z.string().trim().toLowerCase().max(320).email()
export const boxScopeSchema = z.enum(['all', 'assigned']).describe('`all`: every Box open to the workspace; `assigned`: only the Boxes the member is given.')
export const teamRoleSchema = z.enum(['owner', 'admin'])
const creditsSchema = z.number().int().min(1).max(10_000_000).describe(`Whole credits: ${CREDITS_PER_USD} credits = $1.`)
const requestIdSchema = z.guid().describe('Drawn once per intent and sent again on every retry of it: the same id never moves credit twice.')

export const pageQuery = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(200).optional().describe('The `nextCursor` of the previous page.'),
})

export function pageOf<T extends z.ZodType>(item: T) {
    return z.object({ data: z.array(item), nextCursor: z.string().nullable() })
}

export const workspacePath = { workspaceId: organizationWorkspaceIdSchema }

export const organizationBrandSchema = z.object({
    name: z.string(),
    color: z.string().nullable(),
    iconUrl: z.string().nullable(),
    supportEmail: z.string().nullable(),
    docsUrl: z.string().nullable(),
    termsUrl: z.string().nullable(),
    privacyUrl: z.string().nullable(),
    billingUrl: z.string().nullable(),
    theme: organizationThemeSchema.nullable(),
})

export const organizationViewSchema = z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(['active', 'suspended']),
    brand: organizationBrandSchema,
    // `max` is the quantity paid for: creating past it answers `workspace_limit_reached`.
    workspaces: z.object({ used: z.number().int(), max: z.number().int() }),
    credit: z.object({ balanceMicros: z.number().int() }),
})
export type OrganizationView = z.infer<typeof organizationViewSchema>

const httpsUrl = z.string().trim().max(500).url().startsWith('https://')

const THEME_DESCRIPTION =
    'The full theme: `light` and `dark` map a variable of the app (`background`, `primary`, `radius`, `relief-solid`…) to its value, `fonts` sets `text`, `heading` and `code` (`{ "source": "google", "family": "Fraunces" }`; a font file is uploaded from the console only and kept while its `fileName` is sent again), `css` is added after it as it is, without `@import` nor links to other sites. Every value is checked against its kind. Null goes back to the single `color`.'

export const updateOrganizationBrandSchema = z
    .object({
        name: z.string().trim().min(1).max(40),
        color: z
            .string()
            .regex(/^#[0-9a-fA-F]{6}$/)
            .nullable(),
        supportEmail: emailSchema.nullable(),
        docsUrl: httpsUrl.nullable(),
        termsUrl: httpsUrl.nullable(),
        privacyUrl: httpsUrl.nullable(),
        billingUrl: httpsUrl.nullable(),
        theme: organizationThemeSchema.nullable().describe(THEME_DESCRIPTION),
    })
    .partial()
    .refine(input => Object.keys(input).length > 0, { message: 'Send at least one field' })

export const WORKSPACE_SETUP_STATES = ['pending', 'running', 'ready', 'failed'] as const

// Where the provisioning of a workspace created with Boxes or coworkers stands, step by step.
export const workspaceSetupSchema = z.object({
    status: z.enum(WORKSPACE_SETUP_STATES),
    steps: z.array(z.object({ name: z.string(), status: z.enum(WORKSPACE_SETUP_STATES), error: z.string().optional() })),
    updatedAt: z.string(),
})
export type WorkspaceSetup = z.infer<typeof workspaceSetupSchema>

export const organizationWorkspaceSchema = z.object({
    id: z.number().int(),
    name: z.string().nullable(),
    externalId: z.string().nullable(),
    locale: z.string(),
    // `suspended`: cut off with the whole organization, not put away on its own.
    status: z.enum(['active', 'archived', 'suspended']),
    // `none` until a first Box claims a machine for it.
    machine: z.enum(['none', 'running', 'archiving', 'archived', 'restoring', 'error']),
    // The size the organization pays for. A change takes a few minutes to reach the machine.
    machineSize: z.enum(MACHINE_SIZES),
    createdAt: z.string(),
    lastActiveAt: z.string().nullable(),
    memberCount: z.number().int(),
    coworkerCount: z.number().int(),
    // Spent since its month began and what it can still spend, in millionths of a dollar.
    credit: z.object({ usedMicros: z.number(), leftMicros: z.number(), given: z.boolean() }),
    setup: workspaceSetupSchema.nullable(),
})
export type OrganizationWorkspace = z.infer<typeof organizationWorkspaceSchema>

const machineSizeLine = (size: MachineSize) => {
    const { vcpus, memoryGib, diskGib } = MACHINE_SPECS[size]
    const cents = machinePriceCents(size)
    return `${size} (${vcpus} vCPU, ${memoryGib} GB memory, ${diskGib} GB disk, ${cents === 0 ? 'included' : `$${cents / 100} a month`})`
}

export const resizeOrganizationWorkspaceSchema = z.object({ size: z.enum(MACHINE_SIZES).describe(MACHINE_SIZES.map(machineSizeLine).join(', ')) })

export const newWorkspaceMemberSchema = z.object({
    email: emailSchema,
    role: workspaceRoleSchema.default('member'),
    boxScope: boxScopeSchema.default('all'),
    notify: z
        .boolean()
        .default(true)
        .describe('False: Rerun sends no email. The person joins by signing in with this address on your address, or with `inviteUrl`, which you pass on yourself.'),
})

export const workspaceInvitationSchema = z.object({
    id: z.string(),
    email: z.string(),
    role: workspaceRoleSchema,
    boxScope: boxScopeSchema,
    createdAt: z.string(),
})

export const workspaceMemberSchema = z.object({
    userId: z.string(),
    email: z.string().nullable(),
    name: z.string().nullable(),
    role: workspaceRoleSchema,
    boxScope: boxScopeSchema,
})

export const invitedMemberSchema = z.object({ email: z.string(), inviteUrl: z.string().nullable() })

export const newBoxSchema = z.object({ name: z.string().trim().min(1).max(60) })

export const newCoworkerSchema = z
    .looseObject({
        name: z.string().trim().min(1).max(60),
        box: z.string().trim().min(1).max(60).describe('The name of a Box of `boxes`, or of one the workspace already has.'),
        soul: z.string().max(50_000).optional().describe('Who the coworker is: its system prompt.'),
    })
    .describe('Every other argument of the MCP tool create_agent is accepted too.')

// Who may install a template of the organization: its own team only, every one of its workspaces, or
// a few of them. Its team installs any of them anywhere in the organization.
export const ORGANIZATION_TEMPLATE_REACHES = ['internal', 'all', 'chosen'] as const
export type OrganizationTemplateReachKind = (typeof ORGANIZATION_TEMPLATE_REACHES)[number]

export const organizationTemplateReachSchema = z
    .discriminatedUnion('kind', [
        z.object({ kind: z.literal('internal') }),
        z.object({ kind: z.literal('all') }),
        z.object({ kind: z.literal('chosen'), workspaceIds: z.array(organizationWorkspaceIdSchema).min(1).max(500) }),
    ])
    .describe('`internal`: your team only; `all`: every workspace of the organization finds it in its library; `chosen`: only `workspaceIds`.')
export type OrganizationTemplateReach = z.infer<typeof organizationTemplateReachSchema>

export const organizationTemplateSchema = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    coworkers: z.array(z.object({ name: z.string(), role: z.string() })),
    // The workspace it was captured from, null once that workspace is deleted.
    sourceWorkspaceId: z.number().int().nullable(),
    reach: organizationTemplateReachSchema,
    // Workspaces that have coworkers installed from it.
    installCount: z.number().int(),
    capturedAt: z.string(),
})
export type OrganizationTemplate = z.infer<typeof organizationTemplateSchema>

export const templateNameSchema = z.string().trim().min(1).max(50)
export const templateDescriptionSchema = z.string().trim().max(500)
const coworkerIdsSchema = z.array(z.guid()).min(1).max(20).describe('Coworkers of the workspace, captured as they are now: their soul, skills, files, schedules and tools.')

export const createOrganizationTemplateSchema = z.object({
    name: templateNameSchema,
    description: templateDescriptionSchema.default(''),
    workspaceId: organizationWorkspaceIdSchema.describe('The workspace of the organization the coworkers are captured from.'),
    coworkerIds: coworkerIdsSchema,
    reach: organizationTemplateReachSchema.default({ kind: 'internal' }),
})
export type CreateOrganizationTemplateInput = z.infer<typeof createOrganizationTemplateSchema>

export const captureOrganizationTemplateSchema = z.object({
    workspaceId: organizationWorkspaceIdSchema.optional().describe('Defaults to the workspace it was captured from.'),
    coworkerIds: coworkerIdsSchema,
})

export const updateOrganizationTemplateSchema = z
    .object({ name: templateNameSchema, description: templateDescriptionSchema, reach: organizationTemplateReachSchema })
    .partial()
    .refine(input => Object.keys(input).length > 0, { message: 'Send at least one field' })

export const templateToInstallSchema = z.object({
    id: z.guid().describe('A template of the organization.'),
    box: z.string().trim().min(1).max(60).optional().describe('The name of the Box its coworkers land in. Defaults to the first Box of the workspace.'),
})

export const installOrganizationTemplatesSchema = z.object({ templates: z.array(templateToInstallSchema).min(1).max(20) })

export const installedOrganizationTemplatesSchema = z.object({
    installed: z.array(z.object({ templateId: z.string(), coworkerIds: z.array(z.string()), alreadyInstalled: z.boolean() })),
})

export const createOrganizationWorkspaceSchema = z.object({
    name: z.string().trim().min(1).max(60),
    locale: z.string().max(10).optional().describe('The language of the workspace, as a language code (`fr`, `es`, `zh-TW`…). Defaults to English.'),
    externalId: externalIdSchema.optional(),
    credits: creditsSchema.optional().describe('Credit moved from the organization to the new workspace.'),
    members: z.array(newWorkspaceMemberSchema).max(50).default([]),
    boxes: z.array(newBoxSchema).max(20).default([]).describe('Created once the machine of the workspace is up: follow `setup`.'),
    coworkers: z.array(newCoworkerSchema).max(50).default([]).describe('Created in their Box once the Boxes are up: follow `setup`.'),
    templates: z.array(templateToInstallSchema).max(20).default([]).describe('Templates of the organization, installed after the Boxes and the coworkers: follow `setup`.'),
    models: workspaceModelSettingsSchema.optional().describe('Models of its own: the entries of your catalogue it may pick (`allowed`, null for all), the one its coworkers start on and its monthly cap in dollars. Left out, it follows your Models page. Owner keys only.'),
})
export type CreateOrganizationWorkspaceInput = z.infer<typeof createOrganizationWorkspaceSchema>

export const createdOrganizationWorkspaceSchema = z.object({
    workspace: organizationWorkspaceSchema,
    members: z.array(invitedMemberSchema),
    // True when `externalId` named a workspace made before: nothing was created.
    replayed: z.boolean(),
    // False when the starting credit could not move: give it again with allocateCredit.
    creditMoved: z.boolean(),
})

export const updateOrganizationWorkspaceSchema = z
    .object({
        name: z.string().trim().min(1).max(60),
        locale: z.string().max(10),
        externalId: externalIdSchema.nullable(),
    })
    .partial()
    .refine(input => Object.keys(input).length > 0, { message: 'Send at least one field' })

export const workspaceListQuerySchema = pageQuery.extend({
    externalId: externalIdSchema.optional(),
    status: z.enum(['active', 'archived', 'suspended']).optional(),
})

export const teamMemberSchema = z.object({ userId: z.string(), email: z.string().nullable(), name: z.string().nullable(), role: teamRoleSchema })
export const teamInvitationSchema = z.object({ id: z.string(), email: z.string(), role: teamRoleSchema, createdAt: z.string(), expiresAt: z.string() })

export const creditMovementSchema = z.object({
    id: z.string(),
    kind: z.enum(['purchase', 'adjustment', 'allocation', 'take_back']),
    micros: z.number(),
    balanceAfterMicros: z.number(),
    workspaceId: z.number().int().nullable(),
    createdAt: z.string(),
})

export const creditChangeSchema = z.object({ credits: creditsSchema, requestId: requestIdSchema })

export const workspaceUsageSchema = z.object({
    period: z.object({ start: z.string(), end: z.string() }),
    days: z.array(z.object({ day: z.string(), aiMicros: z.number(), dataMicros: z.number() })),
    bySource: z.array(z.object({ kind: z.enum(['ai', 'data']), source: z.string(), micros: z.number(), calls: z.number() })),
    byCoworker: z.array(z.object({ coworker: z.object({ id: z.string(), name: z.string() }).nullable(), aiMicros: z.number(), dataMicros: z.number() })),
})

export const organizationUsageSchema = z.object({
    workspaces: z.array(z.object({ workspaceId: z.number().int(), name: z.string().nullable(), usedMicros: z.number(), leftMicros: z.number(), spentPerDayMicros: z.number() })),
})

export const boxSummarySchema = z.object({ id: z.string(), name: z.string(), coworkerCount: z.number().int(), createdAt: z.string().nullable() })

export const BOX_ACCESS_LEVELS = ['none', 'use', 'manage'] as const

// What the account tools answer: the same objects as the MCP server of a workspace, documented with
// each tool there.
export const toolResultSchema = z.looseObject({})
export const toolArgumentsSchema = z.looseObject({}).describe('The arguments of the tool, as its inputSchema lists them.')

export const workspaceToolSchema = z.object({ name: z.string(), description: z.string(), access: z.enum(ORGANIZATION_API_ACCESS), inputSchema: z.looseObject({}) })

export const organizationWebhookSchema = z.object({ id: z.string(), name: z.string(), url: z.string(), events: z.array(z.string()), enabled: z.boolean(), createdAt: z.string() })

export const coworkerPath = { ...workspacePath, coworkerId: z.guid() }
export const boxPath = { ...workspacePath, boxId: z.guid() }
export const memberPath = { ...workspacePath, userId: z.guid() }
export const invitationPath = { ...workspacePath, invitationId: z.guid() }
export const templatePath = { templateId: z.guid() }

type OperationInput = {
    method: HubMethod
    // Under ORGANIZATION_API_BASE, parameters in braces, each declared in `params`.
    path: `/${string}`
    access: OrganizationApiAccess
    // The tool's description and the OpenAPI summary (its first sentence): the only documentation an
    // AI agent reads, so what is surprising belongs here.
    description: string
    params?: z.ZodRawShape
    query?: z.ZodObject
    body?: z.ZodType
    response: z.ZodType | 'none'
    status?: number
    // Only an owner of the organization may: the team, the brand.
    ownerOnly?: true
    deprecated?: true
    // Runs this account tool in the workspace, its arguments the body: the same code as the workspace's
    // own MCP server, acting as the organization's team.
    accountTool?: string
}

// Also a HubEndpoint, so the hub checks what a route answers against it as it does for the app.
export function operation<const O extends OperationInput>(input: O) {
    const { path, status, ...rest } = input
    return {
        ...rest,
        route: path as O['path'],
        path: `${ORGANIZATION_API_BASE}${path}` as `${typeof ORGANIZATION_API_BASE}${O['path']}`,
        status: status ?? (input.response === 'none' ? 204 : 200),
    }
}
