import { z } from 'zod'

import type { HubMethod } from './hub-endpoint.js'
import { WEBHOOK_MAX_ENDPOINTS } from './webhooks.js'
import { COWORKER_IMAGE_LIMIT, organizationCoworkerImageSchema } from './organization-images.js'
import { organizationModelsSchema, updateOrganizationModelsSchema, updateWorkspaceModelsSchema, workspaceModelsSchema } from './organization-models.js'
import { workspaceSettingsSchema } from './workspace-features.js'

import { captureOrganizationTemplateSchema, confirmation, createOrganizationTemplateSchema, creditChangeSchema, creditMovementSchema, emailSchema, installedOrganizationTemplatesSchema, installOrganizationTemplatesSchema, operation, organizationTemplateSchema, organizationUsageSchema, organizationViewSchema, organizationWebhookSchema, pageQuery, teamInvitationSchema, teamMemberSchema, teamRoleSchema, toolArgumentsSchema, toolResultSchema, updateOrganizationBrandSchema, updateOrganizationTemplateSchema, templatePath, workspacePath, workspaceToolSchema, workspaceUsageSchema } from './organization-api-schemas.js'
import { workspaceOperations } from './organization-api-workspaces.js'

// The API of an organization: what an agency runs from its own code (a script, Zapier, its backend) or
// from an AI agent, on its clients' workspaces. Every operation is declared once here, and the hub
// serves it twice from that declaration: as a REST route under ORGANIZATION_API_BASE and as a tool of
// the organization's MCP server, both answering through the same handler.

export {
    ORGANIZATION_API_BASE,
    ORGANIZATION_MCP_PATH,
    ORGANIZATION_API_KEY_PREFIX,
    ORGANIZATION_API_ACCESS,
    ORGANIZATION_API_ERROR_CODES,
    organizationApiErrorSchema,
    organizationWorkspaceIdSchema,
    externalIdSchema,
    organizationBrandSchema,
    organizationViewSchema,
    updateOrganizationBrandSchema,
    WORKSPACE_SETUP_STATES,
    workspaceSetupSchema,
    organizationWorkspaceSchema,
    newWorkspaceMemberSchema,
    newBoxSchema,
    newCoworkerSchema,
    ORGANIZATION_TEMPLATE_REACHES,
    organizationTemplateReachSchema,
    organizationTemplateSchema,
    templateNameSchema,
    templateDescriptionSchema,
    createOrganizationTemplateSchema,
    captureOrganizationTemplateSchema,
    updateOrganizationTemplateSchema,
    templateToInstallSchema,
    installOrganizationTemplatesSchema,
    installedOrganizationTemplatesSchema,
    createOrganizationWorkspaceSchema,
    createdOrganizationWorkspaceSchema,
    updateOrganizationWorkspaceSchema,
    workspaceListQuerySchema,
    teamMemberSchema,
    teamInvitationSchema,
    creditMovementSchema,
    workspaceUsageSchema,
    organizationUsageSchema,
    boxSummarySchema,
    BOX_ACCESS_LEVELS,
    workspaceToolSchema,
    organizationWebhookSchema,
} from './organization-api-schemas.js'
export type {
    OrganizationApiAccess,
    OrganizationApiErrorCode,
    OrganizationApiError,
    OrganizationView,
    WorkspaceSetup,
    OrganizationWorkspace,
    OrganizationTemplateReachKind,
    OrganizationTemplateReach,
    OrganizationTemplate,
    CreateOrganizationTemplateInput,
    CreateOrganizationWorkspaceInput,
} from './organization-api-schemas.js'

// A picture sent through the API, in base64: the proxy in front of the hub cuts a body past 10 MB,
// so a file of some 6 MB at most. It is cut to its centred square and resized like an upload.
const COWORKER_IMAGE_API_MAX_CHARS = 8_000_000
const imageUploadSchema = z.object({
    contentType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    data: z.string().min(1).max(COWORKER_IMAGE_API_MAX_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Send the file in base64, without a data: prefix'),
})

const coworkerImagesViewSchema = z.object({ images: z.array(organizationCoworkerImageSchema), chiefOfStaffImageUrl: z.string().nullable() })
const coworkerImagePath = { imageId: z.string().min(1).max(64) }

export const organizationApi = {
    getOrganization: operation({
        method: 'GET',
        path: '/organization',
        access: 'read',
        description: 'Read the organization: its name, brand and status, how many workspaces it holds against the quantity paid for (`workspaces.used` / `workspaces.max`), and the credit left in its reserve.',
        response: organizationViewSchema,
    }),
    updateOrganizationBrand: operation({
        method: 'PATCH',
        path: '/organization/brand',
        access: 'write',
        ownerOnly: true,
        description: 'Change what the clients read under the brand: the name of the product, its colour, the support address, the links to the docs, terms, privacy and billing pages, and the full theme. Only the fields sent change; null clears one. Owner keys only.',
        body: updateOrganizationBrandSchema,
        response: organizationViewSchema,
    }),

    listCoworkerImages: operation({
        method: 'GET',
        path: '/organization/coworker-images',
        access: 'read',
        description: 'List the images the clients give their coworkers in place of a character, in the order they are offered, and the picture of the Chief of Staff (null shows its initials). Every organization starts with 20 base images it can rename or remove. An `id` here is what `imageId` of create_agent and update_agent take.',
        response: coworkerImagesViewSchema,
    }),
    addCoworkerImage: operation({
        method: 'POST',
        path: '/organization/coworker-images',
        access: 'write',
        ownerOnly: true,
        description: `Add an image to the library, at its end: a PNG, JPEG or WebP file in base64 (some 6 MB at most), cut to its centred square and resized. ${COWORKER_IMAGE_LIMIT} images at most. Owner keys only.`,
        body: imageUploadSchema.extend({ name: z.string().trim().max(40) }),
        response: organizationCoworkerImageSchema,
        status: 201,
    }),
    renameCoworkerImage: operation({
        method: 'PATCH',
        path: '/organization/coworker-images/{imageId}',
        access: 'write',
        ownerOnly: true,
        description: 'Rename an image of the library. Owner keys only.',
        params: coworkerImagePath,
        body: z.object({ name: z.string().trim().max(40) }),
        response: organizationCoworkerImageSchema,
    }),
    removeCoworkerImage: operation({
        method: 'DELETE',
        path: '/organization/coworker-images/{imageId}',
        access: 'write',
        ownerOnly: true,
        description: 'Take an image out of the library: it is no longer offered, and the coworkers that wear it keep it. Owner keys only.',
        params: coworkerImagePath,
        response: 'none',
    }),
    setChiefOfStaffImage: operation({
        method: 'PUT',
        path: '/organization/chief-of-staff-image',
        access: 'write',
        ownerOnly: true,
        description: 'Deprecated, does nothing: a workspace the organization runs has no Chief of Staff, so there is no picture to set. Still accepted, and answers the library with `chiefOfStaffImageUrl: null`. Owner keys only.',
        deprecated: true,
        body: z.object({ image: imageUploadSchema.nullable() }),
        response: coworkerImagesViewSchema,
    }),

    ...workspaceOperations,

    listTemplates: operation({
        method: 'GET',
        path: '/templates',
        access: 'read',
        description: 'List the templates of your organization: their coworkers, who may install them and how many workspaces did.',
        response: z.object({ data: z.array(organizationTemplateSchema) }),
    }),
    getTemplate: operation({
        method: 'GET',
        path: '/templates/{templateId}',
        access: 'read',
        description: 'Read one template of your organization.',
        params: templatePath,
        response: organizationTemplateSchema,
    }),
    createTemplate: operation({
        method: 'POST',
        path: '/templates',
        access: 'write',
        description:
            'Make a template of coworkers of one of your workspaces: they are captured as they are now (soul, skills, files, schedules, tools), minus their secrets and the files the capture leaves out by default. Never reviewed, never public: only your organization sees it. Internal unless `reach` says otherwise.',
        body: createOrganizationTemplateSchema,
        response: organizationTemplateSchema,
        status: 201,
    }),
    captureTemplate: operation({
        method: 'POST',
        path: '/templates/{templateId}/capture',
        access: 'write',
        description: 'Capture the template again: it becomes these coworkers as they are now. The coworkers already installed from it do not change, an installation is a copy.',
        params: templatePath,
        body: captureOrganizationTemplateSchema,
        response: organizationTemplateSchema,
    }),
    updateTemplate: operation({
        method: 'PATCH',
        path: '/templates/{templateId}',
        access: 'write',
        description: 'Rename a template, change its description, or who may install it (`reach`).',
        params: templatePath,
        body: updateOrganizationTemplateSchema,
        response: organizationTemplateSchema,
    }),
    deleteTemplate: operation({
        method: 'DELETE',
        path: '/templates/{templateId}',
        access: 'write',
        description: 'Delete a template. The coworkers installed from it stay. Requires confirm: true.',
        params: templatePath,
        query: z.object({ confirm: confirmation }),
        response: 'none',
    }),
    installTemplates: operation({
        method: 'POST',
        path: '/workspaces/{workspaceId}/templates',
        access: 'write',
        description:
            'Install templates of your organization in a workspace, whoever they are offered to: each adds a copy of its coworkers to a Box (the first one unless `box` names another; one is made if the workspace has none). A template already installed there answers the coworkers it put in.',
        params: workspacePath,
        body: installOrganizationTemplatesSchema,
        response: installedOrganizationTemplatesSchema,
    }),

    listWorkspaceTools: operation({
        method: 'GET',
        path: '/workspaces/{workspaceId}/tools',
        access: 'read',
        description: 'List the tools of the workspace MCP server that runWorkspaceTool reaches: skills, scheduled tasks, triggers, Vault, Brain, conversations, databases, published pages. A read key sees the read tools only.',
        params: workspacePath,
        response: z.object({ tools: z.array(workspaceToolSchema) }),
    }),
    runWorkspaceTool: operation({
        method: 'POST',
        path: '/workspaces/{workspaceId}/tools/{tool}',
        access: 'read',
        description: 'Run one tool of the workspace MCP server in a workspace, as your team. Its arguments are the body; what it answers is the tool result. A read key runs the read tools only.',
        params: { ...workspacePath, tool: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/) },
        body: toolArgumentsSchema,
        response: toolResultSchema,
    }),

    getCredit: operation({
        method: 'GET',
        path: '/credit',
        access: 'read',
        description: 'The credit left in the reserve of the organization and its movements, newest first: purchases, adjustments, credit given to a workspace and taken back.',
        query: pageQuery.pick({ cursor: true }),
        response: z.object({ balanceMicros: z.number(), movements: z.array(creditMovementSchema), nextCursor: z.string().nullable() }),
    }),
    allocateCredit: operation({
        method: 'POST',
        path: '/workspaces/{workspaceId}/credit',
        access: 'write',
        description: 'Move credit from the reserve of the organization to a workspace.',
        params: workspacePath,
        body: creditChangeSchema,
        response: z.object({ balanceMicros: z.number() }),
    }),
    takeBackCredit: operation({
        method: 'POST',
        path: '/workspaces/{workspaceId}/credit/take-back',
        access: 'write',
        description: 'Take unspent credit back from a workspace into the reserve: at most what it was given and has not spent. Answers how much moved.',
        params: workspacePath,
        body: creditChangeSchema,
        response: z.object({ micros: z.number(), balanceMicros: z.number() }),
    }),

    getUsage: operation({
        method: 'GET',
        path: '/usage',
        access: 'read',
        description: 'What each workspace spent of its credit since its month began, what it has left and its pace per day.',
        response: organizationUsageSchema,
    }),
    getWorkspaceUsage: operation({
        method: 'GET',
        path: '/workspaces/{workspaceId}/usage',
        access: 'read',
        description: 'Where the credit of one workspace went this month: by day, by model or paid data source, and by coworker.',
        params: workspacePath,
        response: workspaceUsageSchema,
    }),

    getAccessDefaults: operation({
        method: 'GET',
        path: '/access',
        access: 'read',
        description: 'Read what the clients of your workspaces may do by default: each feature on or off, and how much of a coworker (its instructions, skills, memory and tools) they reach with `coworkerConfig` (`edit`, `view` or `hidden`). A workspace with no settings of its own follows these.',
        response: z.object({ settings: workspaceSettingsSchema }),
    }),
    updateAccessDefaults: operation({
        method: 'PUT',
        path: '/access',
        access: 'write',
        description: 'Replace the default access of your clients: every workspace that follows the defaults takes the change at once. A closed feature disappears from the app of the client and the hub refuses it; your own team keeps everything. `coworkerConfig: hidden` also closes `computer`, `shareLinks` and `apiKeys`.',
        body: z.object({ settings: workspaceSettingsSchema }),
        response: z.object({ settings: workspaceSettingsSchema }),
    }),
    getWorkspaceAccess: operation({
        method: 'GET',
        path: '/workspaces/{workspaceId}/access',
        access: 'read',
        description: 'Read what the client of one workspace may do: `followsDefaults` is true while it has no settings of its own.',
        params: workspacePath,
        response: z.object({ followsDefaults: z.boolean(), settings: workspaceSettingsSchema }),
    }),
    updateWorkspaceAccess: operation({
        method: 'PUT',
        path: '/workspaces/{workspaceId}/access',
        access: 'write',
        description: 'Give one workspace settings of its own, or `settings: null` to put it back on your defaults.',
        params: workspacePath,
        body: z.object({ settings: workspaceSettingsSchema.nullable() }),
        response: z.object({ followsDefaults: z.boolean(), settings: workspaceSettingsSchema }),
    }),

    getModels: operation({
        method: 'GET',
        path: '/models',
        access: 'read',
        description: 'Read where the coworkers of your workspaces get their models: `rerun_credit` (the credit you hand out) or `own_key` (your OpenRouter key, called by Rerun for them; the credit then only pays for paid data), the last 4 characters of the key, your `catalog` and the default monthly cap of a workspace in dollars. The catalogue starts with the three Rerun tiers (`rerun-fast`, `rerun-max`, `rerun-smart`), then your own OpenRouter models; a null `name`, `description` or `model` on a tier is Rerun\'s own. On the credit, your clients pick from the three tiers on Rerun\'s models. `tiers` repeats the models of the tiers for clients written before the catalogue.',
        response: organizationModelsSchema,
    }),
    updateModels: operation({
        method: 'PATCH',
        path: '/models',
        access: 'write',
        ownerOnly: true,
        description: 'Change where your clients\' models come from. `key` sets your OpenRouter key (checked with OpenRouter first, never returned) or removes it with null, which puts every workspace without a key of its own back on the credit. `catalog` replaces your catalogue: each entry has an `id` your clients\' coworkers are pinned on (lowercase letters, digits, dots and dashes), a `name`, a short `description` and an OpenRouter `model`, checked against OpenRouter\'s list, which also gives its context window. The three tiers always stay first, whatever you send. `tiers` only changes the model behind `fast`, `balanced` and `smart` (null keeps Rerun\'s). `monthlyCapUsd` stops a workspace that follows your defaults for the rest of the calendar month once it spent that much on a key. Owner keys only.',
        body: updateOrganizationModelsSchema,
        response: organizationModelsSchema,
    }),
    getWorkspaceModels: operation({
        method: 'GET',
        path: '/workspaces/{workspaceId}/models',
        access: 'read',
        description: 'Read the models of one workspace: `settings` null while it follows your Models page, else the entries of your catalogue it may pick (`allowed`, null for all), its default model and its monthly cap. Also the last 4 characters of its own OpenRouter key, why OpenRouter refused it if it did, and what it spent on a key since the month began, in dollars.',
        params: workspacePath,
        response: workspaceModelsSchema,
    }),
    updateWorkspaceModels: operation({
        method: 'PUT',
        path: '/workspaces/{workspaceId}/models',
        access: 'write',
        ownerOnly: true,
        description: 'Give one workspace models of its own (`settings`), or `settings: null` to put it back on your Models page. `key` gives it its own OpenRouter key, which pays for its models instead of yours (checked with OpenRouter first, never returned, never reaches the client), or removes it with null. Either may be left out. A model it is not allowed is refused by Rerun and leaves its pickers. A new default model is set on its machine first: a machine that does not answer refuses the change, try again once it is up. Owner keys only.',
        params: workspacePath,
        body: updateWorkspaceModelsSchema,
        response: workspaceModelsSchema,
    }),

    listWebhooks: operation({
        method: 'GET',
        path: '/webhooks',
        access: 'read',
        description: 'List the webhooks of the organization. Each hears the events of every workspace you run, plus `workspace.ready` and `workspace.setup_failed`.',
        response: z.object({ webhooks: z.array(organizationWebhookSchema) }),
    }),
    createWebhook: operation({
        method: 'POST',
        path: '/webhooks',
        access: 'write',
        description: `Have Rerun POST events to your URL, signed with the secret it answers (header Rerun-Signature, as for a workspace's webhooks). Events are the types of the workspace webhooks plus workspace.ready and workspace.setup_failed. ${WEBHOOK_MAX_ENDPOINTS} webhooks at most.`,
        body: z.object({ name: z.string().trim().min(1).max(80), url: z.string().trim().max(2048), events: z.array(z.string()).min(1).max(100) }),
        response: organizationWebhookSchema.extend({ secret: z.string() }),
        status: 201,
    }),
    deleteWebhook: operation({
        method: 'DELETE',
        path: '/webhooks/{webhookId}',
        access: 'write',
        description: 'Delete a webhook of the organization: nothing more is sent to it.',
        params: { webhookId: z.guid() },
        response: 'none',
    }),

    listTeam: operation({
        method: 'GET',
        path: '/team',
        access: 'read',
        description: 'List the people of your organization (owners and admins) and the invitations still pending.',
        response: z.object({ members: z.array(teamMemberSchema), invitations: z.array(teamInvitationSchema) }),
    }),
    inviteTeamMember: operation({
        method: 'POST',
        path: '/team/invitations',
        access: 'write',
        ownerOnly: true,
        description: 'Invite someone into your organization: an `admin` runs the workspaces, an `owner` also the team, the brand, the domains and the API keys. Owner keys only.',
        body: z.object({ email: emailSchema, role: teamRoleSchema }),
        response: z.object({ inviteUrl: z.string().nullable() }),
        status: 201,
    }),
    revokeTeamInvitation: operation({
        method: 'DELETE',
        path: '/team/invitations/{invitationId}',
        access: 'write',
        ownerOnly: true,
        description: 'Cancel a pending invitation into the organization. Owner keys only.',
        params: { invitationId: z.guid() },
        response: 'none',
    }),
    removeTeamMember: operation({
        method: 'DELETE',
        path: '/team/members/{userId}',
        access: 'write',
        ownerOnly: true,
        description: 'Take someone out of your organization and of every workspace they opened; the API keys they created stop working. The last owner cannot leave. Owner keys only.',
        params: { userId: z.guid() },
        response: 'none',
    }),
}

export type OrganizationApi = typeof organizationApi
export type OrganizationOperationName = keyof OrganizationApi
export type OrganizationOperation = OrganizationApi[OrganizationOperationName]

export const ORGANIZATION_OPERATION_NAMES = Object.keys(organizationApi) as OrganizationOperationName[]

// The MCP tool of an operation: `createWorkspace` is `create_workspace`.
export function organizationToolName(name: OrganizationOperationName): string {
    return name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
}

const TOOL_OPERATIONS = new Map(ORGANIZATION_OPERATION_NAMES.map(name => [organizationToolName(name), name]))

export function organizationOperationOfTool(tool: string): OrganizationOperationName | null {
    return TOOL_OPERATIONS.get(tool) ?? null
}

export function operationParams(op: OrganizationOperation): z.ZodRawShape {
    return 'params' in op && op.params ? op.params : {}
}

export function operationQuery(op: OrganizationOperation): z.ZodObject | null {
    return 'query' in op && op.query ? op.query : null
}

export function operationBody(op: OrganizationOperation): z.ZodObject | null {
    return 'body' in op && op.body instanceof z.ZodObject ? op.body : null
}

// The arguments of an operation's tool: its path parameters, query and body in one flat object. The
// hub splits them back and checks each part with its own schema, refinements included.
export function organizationToolInput(op: OrganizationOperation): z.ZodObject {
    const query = operationQuery(op)
    const body = operationBody(op)
    const merged = z.object({ ...operationParams(op), ...(query?.shape ?? {}), ...(body?.shape ?? {}) })
    return body && body._zod.def.catchall ? merged.loose() : merged
}

// The keys of a tool's arguments that are not its body.
export function operationArgumentKeys(op: OrganizationOperation): Set<string> {
    return new Set([...Object.keys(operationParams(op)), ...Object.keys(operationQuery(op)?.shape ?? {})])
}

type CompiledRoute = { name: OrganizationOperationName; method: HubMethod; pattern: RegExp; keys: string[] }

const COMPILED_ROUTES: CompiledRoute[] = ORGANIZATION_OPERATION_NAMES.map(name => {
    const op = organizationApi[name]
    const keys: string[] = []
    const source = op.route.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{(\w+)\\?\}/g, (_, key: string) => {
        keys.push(key)
        return '([^/]+)'
    })
    return { name, method: op.method, pattern: new RegExp(`^${source}/?$`), keys }
})

export type OrganizationRouteMatch = { name: OrganizationOperationName; params: Record<string, string> } | { name: null; allowed: HubMethod[] }

// The operation a REST call names, its path relative to ORGANIZATION_API_BASE. A path that exists
// under another method lists the ones it takes, for a 405.
export function matchOrganizationRoute(method: string, route: string): OrganizationRouteMatch {
    const allowed: HubMethod[] = []
    for (const compiled of COMPILED_ROUTES) {
        const found = compiled.pattern.exec(route)
        if (!found) continue
        if (compiled.method !== method) {
            allowed.push(compiled.method)
            continue
        }
        try {
            return { name: compiled.name, params: Object.fromEntries(compiled.keys.map((key, index) => [key, decodeURIComponent(found[index + 1])])) }
        } catch {
            return { name: null, allowed: [] }
        }
    }
    return { name: null, allowed }
}
